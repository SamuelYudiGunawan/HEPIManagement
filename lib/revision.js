"use strict";

const crypto = require("crypto");
const sheets = require("./sheets");
const drive = require("./drive");
const agents = require("./agents");
const listings = require("./listings");
const propertyStore = require("./propertyStore");
const parser = require("./parser");
const { isRasterImageMime } = require("./imageTypes");
const dates = require("./dates");
const push = require("./push");
const appDb = require("./appDb");
const reviewDb = require("./reviewDb");
const supportDb = require("./supportDb");
const { assertMaxLength } = require("./textLimit");
const { writeMutex } = require("./lock");
const { SHEET_NAMES, ROOT_FOLDER_ID, REVISABLE_FIELDS, TEXT_LIMITS } = require("./config");

const QUEUE_RANGE = "A2:M";
const REVISI_FOLDER_NAME = "REVISI FOTO";
// An agent may send up to 5 reference photos with a request. One photo is
// stored as its file ID (as before); several as the ID of the request's
// folder, which holds foto1..foto5.
const MAX_REFERENCE_PHOTOS = 5;
const PHOTO_IDS_CACHE_MAX = 2000;
const photoIdsCache = new Map();
// backfillCompletedLastUpdated() once copied every completed revision's
// date to its listing's last_updated; that history is done, and applying a
// revision writes last_updated itself. So it no longer runs when the app
// starts (which made the first Cari Listing after a restart wait): only
// after a last_updated write failed in this process, on the next listing
// load.
let completedLastUpdatedBackfillDone = true;
let completedLastUpdatedBackfillPromise = null;

function extFromMime_(mime, fallback) {
  const m = String(mime || "").toLowerCase();
  if (m.indexOf("png") >= 0) return "png";
  if (m.indexOf("webp") >= 0) return "webp";
  if (m.indexOf("gif") >= 0) return "gif";
  if (m.indexOf("jpeg") >= 0 || m.indexOf("jpg") >= 0) return "jpg";
  return fallback || "jpg";
}

function normalizeName_(s) {
  return String(s || "").toLowerCase().trim();
}

function badRequest_(message, status) {
  const err = new Error(message);
  err.statusCode = status || 400;
  return err;
}

function newRevisionId_() {
  return "REV-" + Date.now() + "-" + crypto.randomBytes(3).toString("hex");
}

function rowToObj(row, rowNumber) {
  row = row || [];
  let perubahan = [];
  try {
    perubahan = JSON.parse(row[5] || "[]");
    if (!Array.isArray(perubahan)) perubahan = [];
  } catch (e) {
    perubahan = [];
  }
  return {
    revisionId: String(row[0] || ""),
    fileId: String(row[1] || ""),
    namaListing: String(row[2] || ""),
    kodeAgen: String(row[3] || ""),
    namaAgen: String(row[4] || ""),
    perubahan,
    fotoBaruId: String(row[6] || ""),
    catatan: String(row[7] || ""),
    status: String(row[8] || "pending"),
    feedback: String(row[9] || ""),
    dateCreated: String(row[10] || ""),
    dateUpdated: String(row[11] || ""),
    narasi: String(row[12] || ""),
    rowNumber
  };
}

async function getQueueRows() {
  await sheets.ensureRevisionSheet();
  return sheets.getValues(SHEET_NAMES.REVISIONS, QUEUE_RANGE);
}

async function findRow(revisionId) {
  if (appDb.enabled()) return reviewDb.findRevision(revisionId);
  const values = await getQueueRows();
  for (let i = 0; i < values.length; i++) {
    if (String((values[i] || [])[0] || "") === String(revisionId || "")) {
      return rowToObj(values[i], i + 2);
    }
  }
  return null;
}

// filter: { agentCode, status, updatedSince } — MySQL applies it in the
// query; Sheets reads the whole tab and filters in memory.
async function listRows(filter) {
  filter = filter || {};
  if (appDb.enabled()) return reviewDb.listRevisions(filter);
  const values = await getQueueRows();
  const sinceMs = filter.updatedSince ? Date.parse(filter.updatedSince) : 0;
  return values.map((row, i) => rowToObj(row, i + 2)).filter((row) => {
    if (filter.agentCode && row.kodeAgen !== filter.agentCode) return false;
    if (filter.status && row.status !== filter.status) return false;
    if (sinceMs && dates.dateCreatedMs(row.dateUpdated) < sinceMs) return false;
    return true;
  });
}

async function insertRow(obj) {
  if (appDb.enabled()) return reviewDb.insertRevision(obj);
  await sheets.ensureRevisionSheet();
  await sheets.appendValues(SHEET_NAMES.REVISIONS, [[
    obj.revisionId, obj.fileId, obj.namaListing, obj.kodeAgen, obj.namaAgen, JSON.stringify(obj.perubahan || []),
    obj.fotoBaruId, obj.catatan, obj.status, obj.feedback, obj.dateCreated, obj.dateUpdated, obj.narasi
  ]]);
}

// Status-only changes keep writing just columns I:L in Sheets, as before;
// a resubmission rewrites F:M. MySQL updates only the given columns.
async function updateRow(row, changes) {
  if (appDb.enabled()) return reviewDb.updateRevision(row.revisionId, changes);
  const next = Object.assign({}, row, changes);
  const touchesRequest = ["perubahan", "fotoBaruId", "catatan", "narasi"]
    .some((key) => Object.prototype.hasOwnProperty.call(changes, key));
  if (touchesRequest) {
    await sheets.updateValues(SHEET_NAMES.REVISIONS, "F" + row.rowNumber + ":M" + row.rowNumber, [[
      JSON.stringify(next.perubahan || []), next.fotoBaruId, next.catatan, next.status,
      next.feedback, row.dateCreated, next.dateUpdated, next.narasi
    ]]);
    return;
  }
  await sheets.updateValues(SHEET_NAMES.REVISIONS, "I" + row.rowNumber + ":L" + row.rowNumber, [[
    next.status, next.feedback, row.dateCreated, next.dateUpdated
  ]]);
}

function sortNewestFirst(rows) {
  return rows.slice().sort((a, b) => String(b.dateCreated).localeCompare(String(a.dateCreated)));
}

function sortForAdminReview(rows) {
  const active = rows.filter((r) => r.status === "pending" || r.status === "revisi");
  const done = rows.filter((r) => r.status === "selesai" || r.status === "dibatalkan");
  const oldestFirst = (a, b) => String(a.dateCreated).localeCompare(String(b.dateCreated));
  const newestDoneFirst = (a, b) => String(b.dateUpdated || b.dateCreated).localeCompare(String(a.dateUpdated || a.dateCreated));
  return active.sort(oldestFirst).concat(done.sort(newestDoneFirst));
}

// The reference photos sent with a request: foto1..foto5, or "foto" from a
// page opened before multi-photo support.
function referencePhotosFrom_(files) {
  const list = [];
  for (let i = 1; i <= MAX_REFERENCE_PHOTOS + 1; i++) {
    const buf = files["foto" + i];
    if (buf && buf.length) list.push({ buf, mime: files["foto" + i + "Mime"] });
  }
  if (!list.length && files.foto && files.foto.length) list.push({ buf: files.foto, mime: files.fotoMime });
  if (list.length > MAX_REFERENCE_PHOTOS) throw badRequest_("Maksimal " + MAX_REFERENCE_PHOTOS + " foto.");
  return list.map((p) => {
    const mime = String(p.mime || "image/jpeg").split(";")[0] || "image/jpeg";
    if (!isRasterImageMime(mime)) throw badRequest_("Foto harus berupa gambar (JPG, PNG, WEBP atau HEIC).");
    return { buf: p.buf, mime };
  });
}

// File IDs of a request's reference photos. A folder is listed once: its
// photos never change, since sending new photos makes a new folder. A file
// ID (one photo) has no children, so it stands for itself.
async function referencePhotoIds(fotoBaruId) {
  const id = String(fotoBaruId || "").trim();
  if (!id) return [];
  if (photoIdsCache.has(id)) return photoIdsCache.get(id);
  let ids = [id];
  try {
    const photos = (await drive.listChildren(id))
      .filter((f) => String(f.mimeType || "").indexOf("image/") === 0 || parser.isImageName_(f.name))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }))
      .map((f) => f.id);
    if (photos.length) ids = photos;
  } catch (e) {
    // Shown as one photo for now; asked again next time.
    return ids;
  }
  rememberPhotoIds(id, ids);
  return ids;
}

function rememberPhotoIds(id, ids) {
  if (photoIdsCache.size >= PHOTO_IDS_CACHE_MAX) photoIdsCache.delete(photoIdsCache.keys().next().value);
  photoIdsCache.set(id, ids);
}

// Adds fotoIds to the requests still open (Menunggu, Butuh Revisi), a few
// Drive reads at a time. Closed requests ask /api/revision/photos when their
// 📷 is tapped.
async function attachReferencePhotos(rows) {
  const open = rows.filter((r) => r.fotoBaruId && (r.status === "pending" || r.status === "revisi"));
  let next = 0;
  async function worker() {
    while (next < open.length) {
      const r = open[next++];
      r.fotoIds = await referencePhotoIds(r.fotoBaruId);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
}

async function photosFor(agentCode, revisionId) {
  const agent = await agents.requireAgent(agentCode);
  const row = await findRow(String(revisionId || ""));
  if (!row) throw badRequest_("Revisi tidak ditemukan.", 404);
  const own = row.kodeAgen === String(agent.kode || agentCode).toUpperCase().trim();
  if (!own && !agents.isListingEditor(agent)) throw badRequest_("Bukan revisi Anda.", 403);
  return { ids: await referencePhotoIds(row.fotoBaruId) };
}

// Only adminkantor may request a revision for a listing they don't own —
// mirrors (inverted) the SOLD button's admin-only ownership bypass.
function assertCanRequestRevision_(agent, listingAgenName) {
  if (String(agent.status || "").toLowerCase().trim() === "adminkantor") return;
  const owner = normalizeName_(listingAgenName);
  if (!owner) return;
  if (owner === normalizeName_(agent.nama)) return;
  const err = new Error("Anda bukan pemilik listing ini.");
  err.statusCode = 403;
  throw err;
}

async function submitRevision(agentCode, targetFileId, perubahanInput, catatan, files, narasiInput, revisionId, options) {
  files = files || {};
  const removePhoto = !!(options && options.removePhoto);

  assertMaxLength(String(catatan || "").trim(), TEXT_LIMITS.note, "Catatan");
  assertMaxLength(String(narasiInput || ""), TEXT_LIMITS.narasi, "Narasi");
  (Array.isArray(perubahanInput) ? perubahanInput : []).forEach((p) => {
    assertMaxLength(String((p && p.nilaiBaru) || "").trim(), TEXT_LIMITS.fieldValue, "Nilai baru");
  });

  return writeMutex.run(async () => {
    const agent = await agents.requireAgent(agentCode);

    const target = await listings.findPropertyRow(targetFileId);
    if (!target) throw new Error("Listing tidak ditemukan.");

    assertCanRequestRevision_(agent, target.obj.agen);

    let existing = null;
    if (revisionId) {
      existing = await findRow(revisionId);
      if (!existing) throw new Error("Revisi tidak ditemukan.");
      if (existing.fileId !== String(targetFileId)) throw new Error("Ticket revisi tidak sesuai listing.");
      if (existing.kodeAgen !== String(agent.kode || agentCode).toUpperCase().trim()) {
        const err = new Error("Bukan pemilik revisi ini.");
        err.statusCode = 403;
        throw err;
      }
      if (existing.status !== "revisi") throw new Error("Ticket ini tidak sedang menunggu revisi ulang.");
    }

    // Re-validate every requested field against the registry server-side —
    // never trust the client's field list blindly.
    const perubahan = (Array.isArray(perubahanInput) ? perubahanInput : [])
      .map((p) => {
        const fieldKey = String((p && p.field) || "").trim();
        const meta = REVISABLE_FIELDS[fieldKey];
        const nilaiBaru = String((p && p.nilaiBaru) || "").trim();
        if (!meta || !nilaiBaru) return null;
        return {
          field: fieldKey,
          label: meta.label,
          nilaiLama: String(target.obj[meta.sheetCol] || ""),
          nilaiBaru
        };
      })
      .filter(Boolean);

    let fotoBaruId = "";
    const fotos = referencePhotosFrom_(files);
    if (fotos.length) {
      const revisiRoot = await drive.getOrCreateChildFolder(ROOT_FOLDER_ID, REVISI_FOLDER_NAME);
      const monthFolder = await drive.getOrCreateChildFolder(revisiRoot.id, dates.currentBulanTahunFolderName());
      const agentFolder = await drive.getOrCreateChildFolder(monthFolder.id, agent.kode);
      const requestFolder = await drive.createUniqueListingFolder(
        agentFolder.id,
        String(target.obj.file_name || dates.ymd(new Date()))
      );
      // Uploaded side by side, so five photos take about as long as one.
      const uploaded = await Promise.all(fotos.map(async (foto, i) => {
        const name = (fotos.length === 1 ? "foto." : "foto" + (i + 1) + ".") + extFromMime_(foto.mime, "jpg");
        const file = await drive.uploadFile(requestFolder.id, name, foto.mime, foto.buf);
        await drive.shareAnyoneReader(file.id);
        return file.id;
      }));
      fotoBaruId = uploaded.length === 1 ? uploaded[0] : requestFolder.id;
      rememberPhotoIds(fotoBaruId, uploaded);
    }

    // "Revisi Lagi" keeps the earlier reference photo unless a new one is
    // sent or the agent removes it, and keeps an earlier narrative.
    if (existing && !fotoBaruId && !removePhoto) fotoBaruId = existing.fotoBaruId || "";
    const narasi = String(narasiInput || "") || (existing ? existing.narasi || "" : "");

    if (!perubahan.length && !fotoBaruId && !String(catatan || "").trim() && !narasi.trim()) {
      throw new Error("Isi minimal satu perubahan, foto, catatan, atau narasi.");
    }

    const nowIso = new Date().toISOString();
    if (existing) {
      // The reviewer's last feedback stays with the request, so the next
      // review shows what was asked for ("Dikirim ulang" in Review Revisi).
      await updateRow(existing, {
        perubahan,
        fotoBaruId,
        catatan: String(catatan || "").trim(),
        status: "pending",
        feedback: existing.feedback || "",
        dateUpdated: nowIso,
        narasi
      });
    } else {
      await insertRow({
        revisionId: newRevisionId_(),
        fileId: String(targetFileId),
        namaListing: String(target.obj.file_name || ""),
        kodeAgen: agent.kode,
        namaAgen: agent.nama || agent.kode,
        perubahan,
        fotoBaruId,
        catatan: String(catatan || "").trim(),
        status: "pending",
        feedback: "",
        dateCreated: nowIso,
        dateUpdated: nowIso,
        narasi
      });
    }

    // Notification is best-effort; don't keep a mobile upload request open
    // while Sheets/Web Push is being read or written.
    push.notifyAdminKantor({
      title: existing ? "Revisi Dikirim Ulang" : "Revisi Baru",
      body: target.obj.file_name || "Listing",
      url: "/revisi-review"
    }).catch(() => {});

    return { ok: true };
  });
}

async function listForAgent(agentCode) {
  const agent = await agents.requireAgent(agentCode);
  const kodeAgen = String(agent.kode || agentCode || "").toUpperCase().trim();
  const rows = await listRows({ agentCode: kodeAgen });
  await attachReferencePhotos(rows);
  return { rows: sortNewestFirst(rows) };
}

// One-click preview needs the target listing's *current* Drive photo and
// folder. The in-memory listing cache already has both and is refreshed
// whenever a listing, import, SOLD/HOT or applied revision changes Data
// Properti, so a full Data Properti read is only needed when an open
// request points at a listing the cache hides (for example an inactive
// agent's listing).
async function attachListingPreview(rows) {
  const cachedByFileId = {};
  try {
    (await listings.getListings() || []).forEach((item) => { cachedByFileId[item.fileId] = item; });
  } catch (e) {
    // fall through to the full index below
  }
  const needsIndex = rows.some((r) => (r.status === "pending" || r.status === "revisi") && !cachedByFileId[r.fileId]);
  const propIndex = needsIndex ? await listings.getPropertyIndexByFileId() : {};
  rows.forEach((r) => {
    const cached = cachedByFileId[r.fileId];
    if (cached) {
      r.thumbnailId = cached.thumbnail || "";
      r.folderLink = cached.folderLink && cached.folderLink !== "#" ? cached.folderLink : "";
      return;
    }
    const p = propIndex[r.fileId];
    r.thumbnailId = (p && p.thumbnail) || "";
    r.folderLink = (p && p.folder_link) || "";
  });
}

async function listForAdmin(agentCode) {
  await agents.requireListingEditor(agentCode);
  const rows = await listRows();
  await Promise.all([attachListingPreview(rows), attachReferencePhotos(rows)]);
  return { rows: sortForAdminReview(rows) };
}

// Today's view only needs completed revisions; 48 hours safely covers
// "today" in Asia/Jakarta, and review.js applies the exact date check.
async function listForToday() {
  const since = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  return { rows: await listRows({ status: "selesai", updatedSince: since }) };
}

async function backfillCompletedLastUpdated() {
  if (completedLastUpdatedBackfillDone) return { updated: 0 };
  if (completedLastUpdatedBackfillPromise) return completedLastUpdatedBackfillPromise;

  // With MySQL each cell write locks its own row, so the listing page does
  // not wait here behind a long import holding the in-process lock.
  const lock = propertyStore.enabled() ? (fn) => fn() : (fn) => writeMutex.run(fn);
  const run = lock(async () => {
    const [revisionRows, propertyValues] = await Promise.all([
      listRows({ status: "selesai" }),
      listings.getPropertyRows()
    ]);
    const latestCompletedByFileId = new Map();

    revisionRows.forEach((row) => {
      if (row.status !== "selesai" || !row.fileId) return;
      const timestamp = row.dateUpdated || row.dateCreated;
      const timestampMs = dates.dateCreatedMs(timestamp);
      if (!timestampMs) return;
      const previous = latestCompletedByFileId.get(row.fileId);
      if (!previous || timestampMs > previous.timestampMs) {
        latestCompletedByFileId.set(row.fileId, { timestampMs });
      }
    });

    const headers = propertyValues[0] || [];
    const fileIdCol = headers.indexOf("file_id");
    const createdCol = headers.indexOf("date_created");
    const lastUpdatedCol = headers.indexOf("last_updated");
    if (fileIdCol < 0 || lastUpdatedCol < 0) {
      throw new Error("Kolom file_id atau last_updated tidak ditemukan di Data Properti.");
    }

    const updates = [];
    for (let i = 1; i < propertyValues.length; i++) {
      const values = propertyValues[i] || [];
      const fileId = String(values[fileIdCol] || "").trim();
      const latest = latestCompletedByFileId.get(fileId);
      if (!fileId || !latest) continue;

      const createdMs = createdCol >= 0 ? dates.dateCreatedMs(values[createdCol]) : 0;
      const currentRaw = String(values[lastUpdatedCol] || "").trim();
      const currentMs = dates.dateCreatedMs(currentRaw);
      if (latest.timestampMs < createdMs || (currentRaw && latest.timestampMs <= currentMs)) continue;

      updates.push({
        rowNumber: i + 1,
        fileId,
        colIndex: lastUpdatedCol,
        cells: [new Date(latest.timestampMs).toISOString()]
      });
    }

    await propertyStore.writeCellsBatch(updates);
    if (updates.length) listings.invalidateListings();
    return { updated: updates.length };
  });

  completedLastUpdatedBackfillPromise = run.then((result) => {
    completedLastUpdatedBackfillDone = true;
    return result;
  }, (error) => {
    completedLastUpdatedBackfillDone = false;
    throw error;
  }).finally(() => {
    completedLastUpdatedBackfillPromise = null;
  });

  return completedLastUpdatedBackfillPromise;
}

async function giveFeedback(agentCode, revisionId, feedbackText) {
  return writeMutex.run(async () => {
    await agents.requireListingEditor(agentCode);
    assertMaxLength(String(feedbackText || "").trim(), TEXT_LIMITS.note, "Feedback");
    const row = await findRow(revisionId);
    if (!row) throw new Error("Revisi tidak ditemukan.");
    if (row.status === "selesai") {
      const err = new Error("Sudah selesai, tidak bisa diberi feedback lagi.");
      err.statusCode = 403;
      throw err;
    }
    const nowIso = new Date().toISOString();
    await updateRow(row, { status: "revisi", feedback: String(feedbackText || "").trim(), dateUpdated: nowIso });

    push.notifyAgent(row.kodeAgen, {
      title: "Feedback Revisi",
      body: (row.namaListing || "Revisi Anda") + (String(feedbackText || "").trim() ? "\n" + String(feedbackText || "").trim() : ""),
      url: "/revisi-listing"
    }).catch(() => {});

    return { ok: true, status: "revisi" };
  });
}

// Either the owning agent (withdrawing their own request) or an admin/
// adminkantor (rejecting one without applying it) can cancel — mirrors
// assertCanRequestRevision_'s "self OR privileged role" shape, but compared
// by kodeAgen here since that's what's stored directly on the request row,
// rather than by name against the listing's free-text "agen" column.
async function cancelRevision(agentCode, revisionId, reasonInput) {
  const reason = String(reasonInput || "").trim();
  assertMaxLength(reason, TEXT_LIMITS.note, "Alasan");
  return writeMutex.run(async () => {
    const agent = await agents.requireAgent(agentCode);
    const row = await findRow(revisionId);
    if (!row) throw new Error("Revisi tidak ditemukan.");
    if (row.status === "selesai" || row.status === "dibatalkan") {
      const err = new Error("Revisi ini sudah tidak bisa dibatalkan.");
      err.statusCode = 403;
      throw err;
    }
    const isOwner = row.kodeAgen === String(agent.kode || "").toUpperCase().trim();
    if (!isOwner && !agents.isListingEditor(agent)) {
      const err = new Error("Anda bukan pemilik revisi ini.");
      err.statusCode = 403;
      throw err;
    }
    const nowIso = new Date().toISOString();
    // A reason, when given, replaces the feedback so the agent sees why.
    const changes = { status: "dibatalkan", dateUpdated: nowIso };
    if (reason) changes.feedback = reason;
    // Without a reason the agent still has to see that it was the office.
    else if (!isOwner && !row.feedback) changes.feedback = "Dibatalkan oleh kantor.";
    await updateRow(row, changes);
    const withReason = (name) => name + (reason ? "\n" + reason : "");
    if (isOwner) {
      push.notifyAdminKantor({
        title: "Revisi Dibatalkan",
        body: withReason(row.namaListing || "Listing"),
        url: "/revisi-review"
      }).catch(() => {});
    } else {
      push.notifyAgent(row.kodeAgen, {
        title: "Revisi Dibatalkan",
        body: withReason(row.namaListing || "Listing Anda"),
        url: "/revisi-listing"
      }).catch(() => {});
    }
    return { ok: true, status: "dibatalkan" };
  });
}

// The requested changes that are known fields with a value.
function validPerubahan(list) {
  return (Array.isArray(list) ? list : [])
    .map((p) => {
      const fieldKey = String((p && p.field) || "").trim();
      const meta = REVISABLE_FIELDS[fieldKey];
      const nilaiBaru = String((p && p.nilaiBaru) || "").trim();
      if (!meta || !nilaiBaru) return null;
      return { field: fieldKey, meta, nilaiBaru, label: (p && p.label) || meta.label };
    })
    .filter(Boolean);
}

// The narrative with the requested changes written in: the harga block,
// the "di <area>" opening, the furnished line and "Label value" lines.
function draftNarasi(text, perubahan) {
  let narasi = String(text || "");
  for (const item of validPerubahan(perubahan)) {
    if (item.field === "area") narasi = parser.replaceAreaLine_(narasi, item.nilaiBaru);
    else if (item.field === "harga") narasi = parser.replaceHargaBlock_(narasi, item.nilaiBaru);
    else if (item.meta.kind === "furnished") narasi = parser.replaceFurnishedLine_(narasi, item.nilaiBaru);
    else narasi = parser.replaceLabeledLine_(narasi, item.meta.label, parser.buildRevisionLine_(item.meta, item.nilaiBaru));
  }
  return narasi;
}

const squash = (v) => String(v || "").toLowerCase().replace(/\s+/g, " ").trim();
const escapeRe = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The part of the narrative where a field's value is written: the "di
// <area>" opening, the harga block (heading and the next lines), or the
// line starting with the field's label.
function fieldText(text, item) {
  const narasi = String(text || "");
  if (item.field === "area") {
    const m = narasi.match(/^(?:Dijual|Disewakan|Disewa)\b.*?\s+di\s+(.+)$/im);
    return m ? m[1] : "";
  }
  if (item.field === "harga") {
    const m = narasi.match(/^harga\b.*$/im);
    return m ? narasi.slice(m.index).split("\n").slice(0, 4).join(" ") : "";
  }
  const m = narasi.match(new RegExp("^[ \\t\\-\u2022*]*" + escapeRe(item.meta.label) + "\\b.*$", "im"));
  return m ? m[0] : "";
}

// Requested changes the narrative does not show. The saved narrative
// decides the listing data, so these would be lost.
function missingRequestedValues(text, perubahan) {
  return validPerubahan(perubahan).filter((item) => {
    if (item.meta.kind === "furnished") {
      const found = parser.detectFurnished_(text) || "Tidak";
      return found !== item.nilaiBaru;
    }
    return squash(fieldText(text, item)).indexOf(squash(item.nilaiBaru)) === -1;
  }).map((item) => ({ field: item.field, label: item.label, nilaiBaru: item.nilaiBaru }));
}

// Review Revisi editor text: the agent's own narrative when the request has
// one, else the listing narrative with the requested changes written in.
async function getReviewDraft(agentCode, revisionId) {
  await agents.requireListingEditor(agentCode);
  const row = await findRow(revisionId);
  if (!row) throw new Error("Revisi tidak ditemukan.");
  let narasi = String(row.narasi || "");
  let source = "agen";
  if (!narasi.trim()) {
    const current = await listings.getNarrativeText(row.fileId);
    if (!current || !current.success) {
      return { success: false, error: (current && current.error) || "Narasi tidak bisa dimuat." };
    }
    narasi = draftNarasi(current.content || "", row.perubahan);
    source = "listing";
  }
  return { success: true, narasi, source, missing: missingRequestedValues(narasi, row.perubahan) };
}

// What was asked for, for "Cek dengan AI" (lib/revisionAi.js).
async function requestToCheck(agentCode, revisionId) {
  await agents.requireListingEditor(agentCode);
  const row = await findRow(revisionId);
  if (!row) throw Object.assign(new Error("Revisi tidak ditemukan."), { statusCode: 404 });
  return {
    kodeAgen: row.kodeAgen, catatan: String(row.catatan || ""), feedback: String(row.feedback || ""), adaFoto: !!row.fotoBaruId,
    fields: validPerubahan(row.perubahan).map((item) => ({ field: item.field, label: item.label, nilaiBaru: item.nilaiBaru })), perubahan: row.perubahan
  };
}

async function applyRevision(agentCode, revisionId, resolvedPerubahan, files, manualNarasi) {
  files = files || {};

  // Two reviewers saving the same request in different app processes:
  // the second waits for nothing and is told, instead of applying twice.
  const oneAtATime = async (fn) => {
    const result = await supportDb.withNamedLock("revision:" + String(revisionId || "").slice(0, 40), fn);
    if (result.locked) return result.value;
    const err = new Error("Revisi ini sedang disimpan oleh admin lain. Muat ulang halaman sebentar lagi.");
    err.statusCode = 409;
    throw err;
  };

  return writeMutex.run(() => oneAtATime(async () => {
    await agents.requireListingEditor(agentCode);
    const row = await findRow(revisionId);
    if (!row) throw new Error("Revisi tidak ditemukan.");
    if (row.status === "selesai") {
      const err = new Error("Sudah selesai.");
      err.statusCode = 403;
      throw err;
    }

    const hasManualNarasi = manualNarasi !== undefined && manualNarasi !== null;
    const narasiText = hasManualNarasi ? String(manualNarasi || "") : "";
    if (hasManualNarasi && !narasiText.trim()) {
      throw new Error("Narasi tidak boleh kosong.");
    }
    assertMaxLength(narasiText, TEXT_LIMITS.narasi, "Narasi");

    const perubahan = validPerubahan(Array.isArray(resolvedPerubahan) ? resolvedPerubahan : row.perubahan);

    let changed = false;
    const warnings = [];

    if (perubahan.length || hasManualNarasi) {
      const target = await listings.findPropertyRow(row.fileId);
      if (!target) throw new Error("Listing target tidak ditemukan.");

      const file = await drive.getFile(row.fileId, "id,name,mimeType");
      const narasi = hasManualNarasi
        ? narasiText
        : draftNarasi(await drive.getFileText(row.fileId, file.mimeType), perubahan);

      // Every column change is collected first and written in one go after
      // the narrative is saved. A later value for the same column wins, so
      // what the saved narrative says overrides the request.
      const fields = {};
      const setField = (field, value) => {
        if (value === undefined || value === null || String(value).trim() === "") return;
        fields[field] = value;
      };
      let requestedHarga = "";
      for (const item of perubahan) {
        if (item.field === "harga") requestedHarga = item.nilaiBaru;
        else setField(item.meta.sheetCol, item.nilaiBaru);
      }

      // The final narrative in Review Revisi is the source of truth for
      // listing details. Reparse it after applying any field-based edits so
      // values such as price are updated even when no explicit "harga" field
      // was included in the revision request.
      const narasiData = parser.extractData(narasi, file.name, target.obj.bulantahun, {});

      // extractData falls back to the Drive filename for area when it cannot
      // find an opening "... di <area>" line. Only sync area when that line
      // is actually present in the saved narrative.
      if (/(?:Dijual|Disewakan|Disewa)\b.*?\s+di\s+[^\n]+/i.test(narasi)) setField("area", narasiData.area);

      const luasTanah = Number(narasiData.luasTanah) || Number(target.obj.luas_tanah) || 0;
      const luasBangunan = Number(narasiData.luasBangunan) || Number(target.obj.luas_bangunan) || 0;
      const parsedNarrativeHarga = {
        harga: Number(narasiData.harga) || 0,
        hargaPerM2: Number(narasiData.hargaPerM2) || 0
      };
      const parsedHarga = parsedNarrativeHarga.harga > 0
        ? parsedNarrativeHarga
        : requestedHarga
          ? parser.extractHarga_(requestedHarga, luasTanah, luasBangunan)
          : null;
      if (parsedHarga && parsedHarga.harga > 0) {
        setField("harga", parsedHarga.harga);
        setField("harga_per_m2", parsedHarga.hargaPerM2);
      }

      // Sync only values the parser positively recognized. Missing or
      // nonstandard text therefore leaves the existing sheet cell intact.
      if (Number(narasiData.luasTanah) > 0) setField("luas_tanah", narasiData.luasTanah);
      if (Number(narasiData.luasBangunan) > 0) setField("luas_bangunan", narasiData.luasBangunan);
      if (narasiData.kamarTidur) setField("kamar_tidur", narasiData.kamarTidur);
      if (narasiData.kamarMandi) setField("kamar_mandi", narasiData.kamarMandi);
      if (narasiData.listrik) setField("listrik", narasiData.listrik);
      if (narasiData.sumberAir) setField("sumber_air", narasiData.sumberAir);
      if (parser.detectFurnished_(narasi)) setField("furnished", narasiData.furnished);
      if (narasiData.hadap) setField("hadap", narasiData.hadap);
      if (narasiData.garasi) setField("garasi", narasiData.garasi);
      if (narasiData.sertifikat) setField("sertifikat", narasiData.sertifikat);
      if (/full bangunan/i.test(narasi)) setField("full_bangunan", narasiData.fullBangunan);

      // Only real changes are written.
      Object.keys(fields).forEach((field) => {
        if (String(target.obj[field] == null ? "" : target.obj[field]).trim() === String(fields[field]).trim()) delete fields[field];
      });

      // The narrative first: if saving it fails, the listing data is left
      // as it was and the request can simply be saved again.
      await drive.replaceFileContent(row.fileId, file.name, "text/plain", Buffer.from(narasi, "utf8"));
      await listings.updatePropertyFields(row.fileId, fields);

      // The folder name embeds both area and harga ("<prefix> <area> <harga>
      // <kodeAgen>") — each rename call only touches its own token, so both
      // can run when a single ticket changes both fields. A rename that does
      // not work is reported, the revision is still saved.
      const renames = [];
      if (fields.area) renames.push(["area", await listings.renameListingFolderForArea(row.fileId, fields.area)]);
      if (fields.harga) renames.push(["harga", await listings.renameListingFolderForHarga(row.fileId, fields.harga)]);
      renames.forEach(([what, result]) => {
        if (!result || result.renamed || !result.error) return;
        warnings.push("Nama folder Drive belum ikut " + what + " baru: " + result.error);
      });
      changed = true;
    }

    if (files.foto && files.foto.length) {
      const target = await listings.findPropertyRow(row.fileId);
      const oldThumbnailId = target && target.obj.thumbnail;
      if (!oldThumbnailId) throw new Error("Listing ini tidak punya thumbnail untuk diganti.");
      const mime = String(files.fotoMime || "image/jpeg").split(";")[0] || "image/jpeg";
      if (!isRasterImageMime(mime)) throw new Error("Foto harus berupa gambar (JPG, PNG, WEBP atau HEIC).");

      const ext = extFromMime_(mime, "jpg");
      let thumbName = "thumb." + ext;
      let folderId = null;
      try {
        const txtFile = await drive.getFile(row.fileId, "id,parents");
        folderId = (txtFile.parents || [])[0] || null;
        const folder = folderId && await drive.getFile(folderId, "id,name");
        if (folder && folder.name) thumbName = folder.name + "." + ext;
      } catch (e) {
        // best-effort naming only — falls back to a generic name below
      }
      if (!folderId) {
        const oldThumbMeta = await drive.getFile(oldThumbnailId, "id,parents");
        folderId = (oldThumbMeta.parents || [])[0] || null;
      }
      if (!folderId) throw new Error("Tidak menemukan folder listing untuk upload foto baru.");

      // Uploaded as a brand-new file (not an in-place content replace of the
      // same ID) so the listing's photo gets a new URL — Google serves the
      // direct image URL with a 24h browser cache keyed on that exact URL,
      // so overwriting the same file's bytes would leave every visitor
      // who'd already loaded this listing seeing the stale photo for up to
      // a day. A new file ID has never been cached by anyone. The old
      // thumbnail is trashed rather than deleted outright, same as
      // everywhere else this app removes a superseded file.
      const newThumb = await drive.uploadFile(folderId, thumbName, mime, files.foto);
      await drive.shareAnyoneReader(newThumb.id);
      await listings.updatePropertyField(row.fileId, "thumbnail", newThumb.id);
      await drive.trashFile(oldThumbnailId);
      changed = true;
    }

    if (changed) listings.invalidateListings();

    const nowIso = new Date().toISOString();
    await updateRow(row, { status: "selesai", dateUpdated: nowIso });

    try {
      // Update Data Properti only after the revision ticket is persisted as
      // selesai. This timestamp is what the default "Terbaru" sort uses.
      await listings.updatePropertyField(row.fileId, "last_updated", nowIso);
      listings.invalidateListings();
    } catch (error) {
      // The next listing load retries the completed-revision backfill if this
      // second sheet write failed after the revision status was saved.
      completedLastUpdatedBackfillDone = false;
      throw error;
    }

    push.notifyAgent(row.kodeAgen, {
      title: "Revisi Selesai",
      body: row.namaListing || "Listing Anda",
      url: "/revisi-listing"
    }).catch(() => {});

    return { ok: true, status: "selesai", applied: changed, warnings };
  }));
}

module.exports = {
  draftNarasi,
  missingRequestedValues,
  getReviewDraft,
  requestToCheck,
  submitRevision,
  listRows,
  listForAgent,
  listForAdmin,
  listForToday,
  photosFor,
  MAX_REFERENCE_PHOTOS,
  backfillCompletedLastUpdated,
  giveFeedback,
  cancelRevision,
  applyRevision
};
