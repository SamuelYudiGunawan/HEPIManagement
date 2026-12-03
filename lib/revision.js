"use strict";

const crypto = require("crypto");
const sheets = require("./sheets");
const drive = require("./drive");
const agents = require("./agents");
const listings = require("./listings");
const parser = require("./parser");
const dates = require("./dates");
const push = require("./push");
const appDb = require("./appDb");
const reviewDb = require("./reviewDb");
const { assertMaxLength } = require("./textLimit");
const { writeMutex } = require("./lock");
const { SHEET_NAMES, ROOT_FOLDER_ID, REVISABLE_FIELDS, TEXT_LIMITS } = require("./config");

const QUEUE_RANGE = "A2:M";
const REVISI_FOLDER_NAME = "REVISI FOTO";
let completedLastUpdatedBackfillDone = false;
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

async function submitRevision(agentCode, targetFileId, perubahanInput, catatan, files, narasiInput, revisionId) {
  files = files || {};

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
    if (files.foto && files.foto.length) {
      const mime = String(files.fotoMime || "image/jpeg").split(";")[0] || "image/jpeg";
      if (mime.indexOf("image/") !== 0) throw new Error("Foto harus berupa gambar.");
      const revisiRoot = await drive.getOrCreateChildFolder(ROOT_FOLDER_ID, REVISI_FOLDER_NAME);
      const monthFolder = await drive.getOrCreateChildFolder(revisiRoot.id, dates.currentBulanTahunFolderName());
      const agentFolder = await drive.getOrCreateChildFolder(monthFolder.id, agent.kode);
      const requestFolder = await drive.createUniqueListingFolder(
        agentFolder.id,
        String(target.obj.file_name || dates.ymd(new Date()))
      );
      const fotoFile = await drive.uploadFile(
        requestFolder.id,
        "foto." + extFromMime_(mime, "jpg"),
        mime,
        files.foto
      );
      await drive.shareAnyoneReader(fotoFile.id);
      fotoBaruId = fotoFile.id;
    }

    const narasi = String(narasiInput || "");

    if (!perubahan.length && !fotoBaruId && !String(catatan || "").trim() && !narasi.trim()) {
      throw new Error("Isi minimal satu perubahan, foto, catatan, atau narasi.");
    }

    const nowIso = new Date().toISOString();
    if (existing) {
      await updateRow(existing, {
        perubahan,
        fotoBaruId,
        catatan: String(catatan || "").trim(),
        status: "pending",
        feedback: "",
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
  await attachListingPreview(rows);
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

  const run = writeMutex.run(async () => {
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

      const cell = sheets.colLetter(lastUpdatedCol) + (i + 1);
      updates.push({
        range: sheets.a1(SHEET_NAMES.PROPERTIES, cell),
        values: [[new Date(latest.timestampMs).toISOString()]]
      });
    }

    for (let i = 0; i < updates.length; i += 500) {
      await sheets.batchUpdateValues(updates.slice(i, i + 500));
    }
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
async function cancelRevision(agentCode, revisionId) {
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
    await updateRow(row, { status: "dibatalkan", dateUpdated: nowIso });
    if (isOwner) {
      push.notifyAdminKantor({
        title: "Revisi Dibatalkan",
        body: row.namaListing || "Listing",
        url: "/revisi-review"
      }).catch(() => {});
    } else {
      push.notifyAgent(row.kodeAgen, {
        title: "Revisi Dibatalkan",
        body: row.namaListing || "Listing Anda",
        url: "/revisi-listing"
      }).catch(() => {});
    }
    return { ok: true, status: "dibatalkan" };
  });
}

async function applyRevision(agentCode, revisionId, resolvedPerubahan, files, manualNarasi) {
  files = files || {};

  return writeMutex.run(async () => {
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

    const perubahan = (Array.isArray(resolvedPerubahan) ? resolvedPerubahan : row.perubahan)
      .map((p) => {
        const fieldKey = String((p && p.field) || "").trim();
        const meta = REVISABLE_FIELDS[fieldKey];
        const nilaiBaru = String((p && p.nilaiBaru) || "").trim();
        if (!meta || !nilaiBaru) return null;
        return { field: fieldKey, meta, nilaiBaru };
      })
      .filter(Boolean);

    let changed = false;

    if (perubahan.length || hasManualNarasi) {
      const target = await listings.findPropertyRow(row.fileId);
      if (!target) throw new Error("Listing target tidak ditemukan.");

      const file = await drive.getFile(row.fileId, "id,name,mimeType");
      let narasi = hasManualNarasi ? narasiText : await drive.getFileText(row.fileId, file.mimeType);
      let newArea = "";
      let newHarga = "";
      let requestedHarga = "";

      for (const item of perubahan) {
        if (item.field === "area") {
          if (!hasManualNarasi) narasi = parser.replaceAreaLine_(narasi, item.nilaiBaru);
          await listings.updatePropertyField(row.fileId, "area", item.nilaiBaru);
          newArea = item.nilaiBaru;
        } else if (item.field === "harga") {
          requestedHarga = item.nilaiBaru;
          if (!hasManualNarasi) narasi = parser.replaceHargaBlock_(narasi, item.nilaiBaru);
        } else if (item.meta.kind === "furnished") {
          if (!hasManualNarasi) narasi = parser.replaceFurnishedLine_(narasi, item.nilaiBaru);
          await listings.updatePropertyField(row.fileId, item.meta.sheetCol, item.nilaiBaru);
        } else {
          if (!hasManualNarasi) {
            const line = parser.buildRevisionLine_(item.meta, item.nilaiBaru);
            narasi = parser.replaceLabeledLine_(narasi, item.meta.label, line);
          }
          await listings.updatePropertyField(row.fileId, item.meta.sheetCol, item.nilaiBaru);
        }
      }

      // The final narrative in Review Revisi is the source of truth for
      // listing details. Reparse it after applying any field-based edits so
      // values such as price are updated even when no explicit "harga" field
      // was included in the revision request.
      const narasiData = parser.extractData(narasi, file.name, target.obj.bulantahun, {});
      const updateParsedField = async (field, value) => {
        if (value === undefined || value === null || String(value).trim() === "") return;
        if (String(target.obj[field] || "").trim() === String(value).trim()) return;
        await listings.updatePropertyField(row.fileId, field, value);
      };

      // extractData falls back to the Drive filename for area when it cannot
      // find an opening "... di <area>" line. Only sync area when that line
      // is actually present in the saved narrative.
      if (/(?:Dijual|Disewakan|Disewa)\b.*?\s+di\s+[^\n]+/i.test(narasi)) {
        await updateParsedField("area", narasiData.area);
        newArea = narasiData.area;
      }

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
        await updateParsedField("harga", parsedHarga.harga);
        await updateParsedField("harga_per_m2", parsedHarga.hargaPerM2);
        newHarga = parsedHarga.harga;
      }

      // Sync only values the parser positively recognized. Missing or
      // nonstandard text therefore leaves the existing sheet cell intact.
      if (Number(narasiData.luasTanah) > 0) await updateParsedField("luas_tanah", narasiData.luasTanah);
      if (Number(narasiData.luasBangunan) > 0) await updateParsedField("luas_bangunan", narasiData.luasBangunan);
      if (narasiData.kamarTidur) await updateParsedField("kamar_tidur", narasiData.kamarTidur);
      if (narasiData.kamarMandi) await updateParsedField("kamar_mandi", narasiData.kamarMandi);
      if (narasiData.listrik) await updateParsedField("listrik", narasiData.listrik);
      if (narasiData.sumberAir) await updateParsedField("sumber_air", narasiData.sumberAir);
      if (/(?:full\s+furnished|semi\s+furnished|un[\s-]?furnished|\bfurnished\b)/i.test(narasi)) {
        await updateParsedField("furnished", narasiData.furnished);
      }
      if (narasiData.hadap) await updateParsedField("hadap", narasiData.hadap);
      if (narasiData.garasi) await updateParsedField("garasi", narasiData.garasi);
      if (narasiData.sertifikat) await updateParsedField("sertifikat", narasiData.sertifikat);
      if (/full bangunan/i.test(narasi)) await updateParsedField("full_bangunan", narasiData.fullBangunan);

      await drive.replaceFileContent(row.fileId, file.name, "text/plain", Buffer.from(narasi, "utf8"));
      // The folder name embeds both area and harga ("<prefix> <area> <harga>
      // <kodeAgen>") — each rename call only touches its own token, so both
      // can run when a single ticket changes both fields.
      if (newArea) await listings.renameListingFolderForArea(row.fileId, newArea);
      if (newHarga) await listings.renameListingFolderForHarga(row.fileId, newHarga);
      changed = true;
    }

    if (files.foto && files.foto.length) {
      const target = await listings.findPropertyRow(row.fileId);
      const oldThumbnailId = target && target.obj.thumbnail;
      if (!oldThumbnailId) throw new Error("Listing ini tidak punya thumbnail untuk diganti.");
      const mime = String(files.fotoMime || "image/jpeg").split(";")[0] || "image/jpeg";
      if (mime.indexOf("image/") !== 0) throw new Error("Foto harus berupa gambar.");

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

    return { ok: true, status: "selesai", applied: changed };
  });
}

module.exports = {
  submitRevision,
  listForAgent,
  listForAdmin,
  listForToday,
  backfillCompletedLastUpdated,
  giveFeedback,
  cancelRevision,
  applyRevision
};
