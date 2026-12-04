"use strict";

const crypto = require("crypto");
const sheets = require("./sheets");
const drive = require("./drive");
const agents = require("./agents");
const dates = require("./dates");
const parser = require("./parser");
const { isRasterImageMime } = require("./imageTypes");
const push = require("./push");
const appDb = require("./appDb");
const reviewDb = require("./reviewDb");
const formListingDrive = require("./formListingDrive");
const { assertMaxLength } = require("./textLimit");
const { Mutex, writeMutex } = require("./lock");
const folderCache = require("./folderCache");
const { SHEET_NAMES, ROOT_FOLDER_ID, TEXT_LIMITS } = require("./config");

const QUEUE_RANGE = "A2:O";
const FORM_LISTING_FOLDER_NAME = "FORM LISTING";
const PROPERTY_PHOTOS_FOLDER_NAME = "Foto Property";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const MAX_PROPERTY_PHOTOS = 5;

function extFromMime(mime, fallback) {
  const m = String(mime || "").toLowerCase();
  if (m.indexOf("pdf") >= 0) return "pdf";
  if (m.indexOf("png") >= 0) return "png";
  if (m.indexOf("webp") >= 0) return "webp";
  if (m.indexOf("gif") >= 0) return "gif";
  if (m.indexOf("jpeg") >= 0 || m.indexOf("jpg") >= 0) return "jpg";
  return fallback || "bin";
}

// The client sends each property photo under its own field name
// (property1..property5) rather than repeating one field name — that keeps
// the shared readMultipart() helper (used by several routes) untouched,
// since it doesn't accumulate repeated field names into an array.
function collectPropertyFiles(files) {
  const list = [];
  for (let i = 1; i <= MAX_PROPERTY_PHOTOS; i++) {
    const key = "property" + i;
    const buf = files[key];
    if (buf && buf.length) {
      list.push({
        buf,
        mime: String(files[key + "Mime"] || "image/jpeg").split(";")[0] || "image/jpeg"
      });
    }
  }
  return list;
}

function notFound() {
  const err = new Error("File tidak ditemukan.");
  err.statusCode = 404;
  return err;
}

function canSeeSubmission(agent, row) {
  return !!row && (row.kodeAgen === agent.kode || agents.isListingEditor(agent));
}

// Submissions that reference any of these Drive IDs as their form file or
// their property photo folder (or legacy single photo).
async function findRowsByFileRefs(ids) {
  const wanted = (ids || []).map((v) => String(v || "")).filter(Boolean);
  if (!wanted.length) return [];
  if (appDb.enabled()) return reviewDb.findFormsByFileRefs(wanted);
  const rows = await listRows();
  return rows.filter((r) => wanted.includes(r.formFileId) || wanted.includes(r.propertyFileId));
}

// Proxy URL for a form file or property photo. Form Listing files are not
// shared publicly, so the browser loads them through this app, which checks
// that the viewer owns the submission or is admin/adminkantor.
function fileUrl(fileId) {
  return "/api/form-listing/file/" + encodeURIComponent(fileId);
}

// property_file_id can be either a plain image file (every row created
// before multi-photo support) or a folder of up to 5 photos (new rows) —
// this resolves either shape into the same array so callers never need to
// know which case they're in.
// ---- Drive file info, remembered for a while ----
// Opening a form file or photo needs its Drive info (name, type, parent
// folder) for the access check. Keeping it for 30 minutes means a photo that
// was looked at, listed in a gallery or warmed up below starts downloading
// right away instead of waiting for a Drive lookup first. Only Drive's file
// info is remembered: who may see the submission is checked against the
// database on every request.
const FILE_INFO_TTL_MS = 30 * 60 * 1000;
const FILE_INFO_MAX = 3000;
const fileInfoCache = new Map();
const photoListCache = new Map();

function remember(cache, key, value) {
  cache.delete(key);
  cache.set(key, { value, at: Date.now() });
  while (cache.size > FILE_INFO_MAX) cache.delete(cache.keys().next().value);
}

function recall(cache, key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > FILE_INFO_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

async function fileInfo(fileId) {
  const id = String(fileId || "");
  const cached = recall(fileInfoCache, id);
  if (cached) return cached;
  let meta;
  try {
    meta = await drive.getFile(id, "id,name,mimeType,parents,trashed");
  } catch (err) {
    const status = drive.errorStatus(err);
    if (status === 404 || status === 400) throw notFound();
    throw err;
  }
  const info = { id, name: meta.name, mimeType: meta.mimeType, parents: meta.parents || [], trashed: !!meta.trashed };
  remember(fileInfoCache, id, info);
  return info;
}

// The photos in a submission's photo folder. Keyed by the row's last change
// time as well: editing a submission replaces the photos in the same folder
// and updates that time, so an edit is never hidden by an older list, also
// when another app process made the edit.
async function propertyPhotoList(folderId, row) {
  const key = folderId + "|" + String((row && row.dateUpdated) || "");
  const cached = recall(photoListCache, key);
  if (cached) return cached;
  const children = await drive.listChildren(folderId);
  const photos = children
    .filter((f) => parser.isImageName_(f.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType }));
  photos.forEach((f) => remember(fileInfoCache, f.id,
    { id: f.id, name: f.name, mimeType: f.mimeType, parents: [folderId], trashed: false }));
  remember(photoListCache, key, photos);
  return photos;
}

async function photosForRow(row) {
  const propertyFileId = row.propertyFileId;
  const meta = await fileInfo(propertyFileId);
  if (meta.mimeType !== FOLDER_MIME) return [{ fileId: propertyFileId, src: fileUrl(propertyFileId) }];
  const photos = await propertyPhotoList(propertyFileId, row);
  return photos.map((f) => ({ fileId: f.id, src: fileUrl(f.id) }));
}

async function resolvePropertyPhotos(agentCode, propertyFileId) {
  if (!propertyFileId) return [];
  const agent = await agents.requireAgent(agentCode);
  const rows = await findRowsByFileRefs([propertyFileId]);
  const row = rows.find((r) => r.propertyFileId === propertyFileId);
  if (!canSeeSubmission(agent, row)) throw notFound();
  return photosForRow(row);
}

function fileTag(id, version) {
  const hash = crypto.createHash("sha1").update(id + "|" + version).digest("base64url").slice(0, 20);
  return '"' + hash + '"';
}

function tagMatches(ifNoneMatch, tag) {
  return String(ifNoneMatch || "").split(",")
    .some((t) => t.trim().replace(/^W\//, "") === tag);
}

// Opens a form file or property photo, only for the submission's agent or
// admin/adminkantor. Anything else, including IDs that are not part of a
// submission, answers 404 so the endpoint cannot be used to probe Drive.
// The bytes are passed on while Drive sends them, not after the whole file
// has arrived.
//
// Returns `tag` (an ETag) and `changesInPlace`. Editing a submission writes
// the new form into the same Drive file, so the form's name, type and tag
// come from the submission row, which every app process sees change. When
// `ifNoneMatch` already holds the current tag, nothing is downloaded and
// `notModified` is true. Photos never change in place: an edit uploads new
// photo files.
async function openAuthorizedFile(agentCode, fileId, ifNoneMatch) {
  const id = String(fileId || "");
  const agent = await agents.requireAgent(agentCode);
  const meta = await fileInfo(id);
  if (meta.trashed || meta.mimeType === FOLDER_MIME) throw notFound();
  const parents = meta.parents;
  const rows = await findRowsByFileRefs([id].concat(parents));
  const row = rows.find((r) => r.formFileId === id
    || r.propertyFileId === id
    || (r.propertyFileId && parents.includes(r.propertyFileId)));
  if (!canSeeSubmission(agent, row)) throw notFound();
  const changesInPlace = row.formFileId === id;
  const name = (changesInPlace && row.formFileName) || meta.name;
  const mimeType = (changesInPlace && row.formMime) || meta.mimeType;
  const tag = fileTag(id, changesInPlace ? row.dateUpdated : "");
  if (tagMatches(ifNoneMatch, tag)) return { notModified: true, tag, changesInPlace, name, mimeType };
  let file;
  try {
    file = await drive.openFileStream(id);
  } catch (err) {
    const status = drive.errorStatus(err);
    if (status === 404 || status === 400) {
      fileInfoCache.delete(id);
      throw notFound();
    }
    throw err;
  }
  return { stream: file.stream, size: file.size, name, mimeType, tag, changesInPlace };
}

// After the review list is sent, looks up the Drive info of the submissions
// still waiting ("Menunggu" and "Menunggu Revisi") in the background, so the
// first tap on their form or photos does not wait for it. Finished
// submissions are left alone. Errors are ignored; the tap does the lookup.
const WARM_CONCURRENCY = 3;
let warming = null;

function warmWaitingSubmissions(rows) {
  if (warming) return warming;
  const waiting = (rows || []).filter((r) => r.status !== "selesai");
  const jobs = [];
  waiting.forEach((r) => {
    if (r.formFileId) jobs.push(() => fileInfo(r.formFileId));
    if (r.propertyFileId) jobs.push(() => photosForRow(r));
  });
  if (!jobs.length) return Promise.resolve();
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try { await job(); } catch (e) { /* looked up again on tap */ }
    }
  };
  warming = Promise.all(Array.from({ length: Math.min(WARM_CONCURRENCY, jobs.length) }, worker))
    .finally(() => { warming = null; });
  return warming;
}

// New uploads go to the private root when FORM_LISTING_ROOT_FOLDER_ID is
// set (<root>/<KODE>/<Bulan Tahun>), otherwise to the old location under the
// listing root (FORM LISTING/<Bulan Tahun>/<KODE>).
function submissionPath(kodeAgen, monthName) {
  if (formListingDrive.enabled()) {
    return { rootId: formListingDrive.rootId(), names: [kodeAgen, monthName] };
  }
  return { rootId: ROOT_FOLDER_ID, names: [FORM_LISTING_FOLDER_NAME, monthName, kodeAgen] };
}

// Only one request at a time looks up or creates the agent/month folders,
// so two uploads at the same moment never create two "Desember 2026".
const folderMutex = new Mutex();

// Slow path: find or create every folder on the path, one after another.
async function resolveSubmissionPath(kodeAgen, monthName) {
  if (formListingDrive.enabled()) {
    const agentFolder = await formListingDrive.ensureAgentFolder(kodeAgen);
    const monthFolder = await drive.getOrCreateChildFolder(agentFolder.id, monthName);
    return [agentFolder.id, monthFolder.id];
  }
  const ids = [];
  let parentId = ROOT_FOLDER_ID;
  for (const name of submissionPath(kodeAgen, monthName).names) {
    const folder = await drive.getOrCreateChildFolder(parentId, name);
    ids.push(folder.id);
    parentId = folder.id;
  }
  return ids;
}

// Creates the submission's own folder. With the agent/month folders
// remembered (folderCache), this is two Drive round trips: check the
// remembered folders and the new name at the same time, then create. Only
// the first upload of an agent in a month, or after a folder was changed in
// Drive, takes the slow path.
async function createSubmissionFolder(kodeAgen, baseName) {
  const monthName = dates.currentBulanTahunFolderName();
  const { rootId, names } = submissionPath(kodeAgen, monthName);
  const cached = folderCache.get(rootId, names);
  if (cached) {
    const parentId = cached[cached.length - 1];
    const [valid, taken] = await Promise.all([
      folderCache.verify(rootId, names, cached),
      drive.findChildFolder(parentId, baseName).catch(() => null)
    ]);
    if (valid) {
      return taken ? drive.createUniqueListingFolder(parentId, baseName) : drive.createFolder(parentId, baseName);
    }
    folderCache.forget(rootId, names);
  }
  const ids = await folderMutex.run(async () => {
    // Another upload may have looked the folders up while this one waited.
    const again = folderCache.get(rootId, names);
    if (again) return again;
    const resolved = await resolveSubmissionPath(kodeAgen, monthName);
    folderCache.remember(rootId, names, resolved);
    return resolved;
  });
  return drive.createUniqueListingFolder(ids[ids.length - 1], baseName);
}

function rowToObj(row, rowNumber) {
  row = row || [];
  return {
    fileId: String(row[0] || ""),
    tanggal: String(row[1] || ""),
    kodeAgen: String(row[2] || ""),
    namaAgen: String(row[3] || ""),
    formFileId: String(row[4] || ""),
    formFileName: String(row[5] || ""),
    formMime: String(row[6] || ""),
    propertyFileId: String(row[7] || ""),
    narasi: String(row[8] || ""),
    status: String(row[9] || "pending"),
    feedback: String(row[10] || ""),
    dateCreated: String(row[11] || ""),
    dateUpdated: String(row[12] || ""),
    folderLink: String(row[13] || ""),
    judul: String(row[14] || ""),
    rowNumber
  };
}

async function getQueueRows() {
  await sheets.ensureFormListingQueueSheet();
  return sheets.getValues(SHEET_NAMES.FORM_LISTING_QUEUE, QUEUE_RANGE);
}

async function findRow(fileId) {
  if (appDb.enabled()) return reviewDb.findForm(fileId);
  const values = await getQueueRows();
  for (let i = 0; i < values.length; i++) {
    if (String((values[i] || [])[0] || "") === String(fileId || "")) {
      return rowToObj(values[i], i + 2);
    }
  }
  return null;
}

// Input Listing made from a submission: it must still be open. A submission
// that is already Selesai was most likely input by another admin.
async function requireOpenForInput(agentCode, fileId) {
  await agents.requireListingEditor(agentCode);
  const row = await findRow(fileId);
  if (!row) {
    const err = new Error("Form Listing untuk kartu ini tidak ditemukan.");
    err.statusCode = 404;
    throw err;
  }
  if (row.status === "selesai") {
    const err = new Error("Form Listing \"" + (row.judul || row.tanggal || row.fileId) + "\" sudah Selesai, mungkin sudah diinput admin lain. "
      + "Kalau listing ini tetap mau disimpan, klik \"Lepas dari form\" di kartunya.");
    err.statusCode = 409;
    throw err;
  }
  return row;
}

async function listRows(kodeAgen) {
  if (appDb.enabled()) return reviewDb.listForms(kodeAgen ? { agentCode: kodeAgen } : {});
  const values = await getQueueRows();
  const rows = values.map((row, i) => rowToObj(row, i + 2));
  return kodeAgen ? rows.filter((row) => row.kodeAgen === kodeAgen) : rows;
}

// Concurrent Sheets appends can land on the same row, so new queue rows are
// appended one at a time. This is its own small lock: it does not wait for
// the cron import or other agents' saves. A MySQL insert needs no lock.
const queueAppendMutex = new Mutex();

async function insertRow(obj) {
  if (appDb.enabled()) return reviewDb.insertForm(obj);
  await queueAppendMutex.run(() => sheets.appendValues(SHEET_NAMES.FORM_LISTING_QUEUE, [[
    obj.fileId, obj.tanggal, obj.kodeAgen, obj.namaAgen, obj.formFileId, obj.formFileName, obj.formMime,
    obj.propertyFileId, obj.narasi, obj.status, obj.feedback, obj.dateCreated, obj.dateUpdated, obj.folderLink, obj.judul
  ]]));
}

// Status-only changes keep writing just columns J:M in Sheets, as before;
// an edit rewrites E:M. MySQL updates only the given columns.
async function updateRow(row, changes) {
  if (appDb.enabled()) return reviewDb.updateForm(row.fileId, changes);
  const next = Object.assign({}, row, changes);
  const touchesFiles = ["formFileId", "formFileName", "formMime", "propertyFileId", "narasi"]
    .some((key) => Object.prototype.hasOwnProperty.call(changes, key));
  if (touchesFiles) {
    await sheets.updateValues(SHEET_NAMES.FORM_LISTING_QUEUE, "E" + row.rowNumber + ":M" + row.rowNumber, [[
      next.formFileId, next.formFileName, next.formMime, next.propertyFileId,
      next.narasi, next.status, next.feedback, row.dateCreated, next.dateUpdated
    ]]);
    return;
  }
  await sheets.updateValues(SHEET_NAMES.FORM_LISTING_QUEUE, "J" + row.rowNumber + ":M" + row.rowNumber, [[
    next.status, next.feedback, row.dateCreated, next.dateUpdated
  ]]);
}

function sortOldestFirst(rows) {
  return rows.slice().sort((a, b) => String(a.dateCreated).localeCompare(String(b.dateCreated)));
}

// Not run under the global write lock: the Drive uploads take seconds and
// touch nothing the other writers use (the cron import only reads listing
// .txt files). Folder creation and the Sheets append have their own small
// locks (folderMutex, queueAppendMutex).
async function submitOneForm(agentCode, fields, files) {
  fields = fields || {};
  files = files || {};

  const agent = await agents.requireAgent(agentCode);
  const kodeAgen = String(agent.kode || agentCode || "").toUpperCase().trim();

  const formBuf = files.form;
  if (!formBuf || !formBuf.length) throw new Error("Upload form fisik (foto atau PDF).");

  const propertyPhotos = collectPropertyFiles(files);
  if (!propertyPhotos.length) throw new Error("Upload foto property.");
  if (propertyPhotos.length > MAX_PROPERTY_PHOTOS) throw new Error("Maksimal " + MAX_PROPERTY_PHOTOS + " foto property.");
  propertyPhotos.forEach((p) => {
    if (!isRasterImageMime(p.mime)) throw new Error("Foto property harus berupa gambar (JPG, PNG, WEBP atau HEIC).");
  });

  const formMime = String(files.formMime || "").split(";")[0] || "application/octet-stream";
  if (formMime !== "application/pdf" && !isRasterImageMime(formMime)) {
    throw new Error("Form fisik harus foto atau PDF.");
  }

  const narasi = String(fields.narasi || "").trim();
  const judulRaw = String(fields.judul || "").trim();
  assertMaxLength(narasi, TEXT_LIMITS.narasi, "Narasi");
  assertMaxLength(judulRaw, TEXT_LIMITS.judul, "Judul");
  const judul = parser.sanitizeDriveName_(fields.judul);

  const folderBaseName = judul || dates.ymd(new Date());
  const dateFolder = await createSubmissionFolder(kodeAgen, folderBaseName);

  const formName = "form." + extFromMime(formMime, "jpg");
  // These operations are independent after the date folder exists. Running
  // them concurrently keeps the request below common LiteSpeed/Android
  // connection timeouts when Google Drive is slow. Files are not shared
  // publicly; the website shows them through /api/form-listing/file/:id.
  const formUpload = drive.uploadFile(dateFolder.id, formName, formMime, formBuf);
  // The submission folder is brand new, so there is nothing to search for.
  const propertyFolderPromise = drive.createFolder(dateFolder.id, PROPERTY_PHOTOS_FOLDER_NAME);
  const [formFile, propertyFolder] = await Promise.all([formUpload, propertyFolderPromise]);

  await Promise.all(propertyPhotos.map((p, i) => {
    const name = "property" + (i + 1) + "." + extFromMime(p.mime, "jpg");
    return drive.uploadFile(propertyFolder.id, name, p.mime, p.buf);
  }));

  const nowIso = new Date().toISOString();
  const folderLink = dateFolder.webViewLink || drive.folderWebUrl(dateFolder.id);

  await insertRow({
    fileId: dateFolder.id,
    tanggal: dates.ymd(new Date()),
    kodeAgen,
    namaAgen: agent.nama || kodeAgen,
    formFileId: formFile.id,
    formFileName: formName,
    formMime,
    propertyFileId: propertyFolder.id,
    narasi,
    status: "pending",
    feedback: "",
    dateCreated: nowIso,
    dateUpdated: nowIso,
    folderLink,
    judul: judulRaw
  });

  // Notification is best-effort and must not hold the upload response open.
  // A slow push/Sheets notification used to make the mobile fetch look
  // failed even though all files and the queue row were already saved.
  push.notifyAdminKantor({
    title: "Form Listing Baru",
    body: judulRaw || (agent.nama || kodeAgen),
    url: "/form-listing-review"
  }).catch(() => {});

  return { ok: true, fileId: dateFolder.id, folderLink };
}

async function listForAgent(agentCode) {
  const agent = await agents.requireAgent(agentCode);
  const kodeAgen = String(agent.kode || agentCode || "").toUpperCase().trim();
  const rows = await listRows(kodeAgen);
  return { rows: sortOldestFirst(rows) };
}

async function listForAdmin(agentCode) {
  await agents.requireListingEditor(agentCode);
  const rows = await listRows();
  warmWaitingSubmissions(rows);
  return { rows: sortOldestFirst(rows) };
}

async function giveFeedback(agentCode, fileId, feedbackText) {
  return writeMutex.run(async () => {
    await agents.requireListingEditor(agentCode);
    assertMaxLength(String(feedbackText || "").trim(), TEXT_LIMITS.note, "Feedback");
    const row = await findRow(fileId);
    if (!row) throw new Error("Submission tidak ditemukan.");
    if (row.status === "selesai") {
      const err = new Error("Sudah selesai, tidak bisa diberi feedback lagi.");
      err.statusCode = 403;
      throw err;
    }
    const nowIso = new Date().toISOString();
    await updateRow(row, { status: "revisi", feedback: String(feedbackText || "").trim(), dateUpdated: nowIso });

    push.notifyAgent(row.kodeAgen, {
      title: "Feedback Form Listing",
      body: (row.judul || row.tanggal || "Form listing Anda") + (String(feedbackText || "").trim() ? "\n" + String(feedbackText || "").trim() : ""),
      url: "/form-listing"
    }).catch(() => {});

    return { ok: true, status: "revisi" };
  });
}

async function markDone(agentCode, fileId) {
  return writeMutex.run(async () => {
    await agents.requireListingEditor(agentCode);
    const row = await findRow(fileId);
    if (!row) throw new Error("Submission tidak ditemukan.");
    const nowIso = new Date().toISOString();
    await updateRow(row, { status: "selesai", dateUpdated: nowIso });

    push.notifyAgent(row.kodeAgen, {
      title: "Form Listing Selesai",
      body: row.judul || row.tanggal || "Form listing Anda",
      url: "/form-listing"
    }).catch(() => {});

    return { ok: true, status: "selesai" };
  });
}

async function editSubmission(agentCode, fileId, fields, files) {
  fields = fields || {};
  files = files || {};

  return writeMutex.run(async () => {
    const agent = await agents.requireAgent(agentCode);
    const kodeAgen = String(agent.kode || agentCode || "").toUpperCase().trim();

    if (fields.narasi != null) assertMaxLength(String(fields.narasi).trim(), TEXT_LIMITS.narasi, "Narasi");
    const row = await findRow(fileId);
    if (!row) throw new Error("Submission tidak ditemukan.");
    if (row.kodeAgen !== kodeAgen) {
      const err = new Error("Bukan submission Anda.");
      err.statusCode = 403;
      throw err;
    }
    if (row.status === "selesai") {
      const err = new Error("Sudah selesai, tidak bisa diedit.");
      err.statusCode = 403;
      throw err;
    }

    let formFileId = row.formFileId;
    let formFileName = row.formFileName;
    let formMime = row.formMime;
    if (files.form && files.form.length) {
      formMime = String(files.formMime || "").split(";")[0] || "application/octet-stream";
      if (formMime !== "application/pdf" && !isRasterImageMime(formMime)) {
        throw new Error("Form fisik harus foto atau PDF.");
      }
      formFileName = "form." + extFromMime(formMime, "jpg");
      await drive.replaceFileContent(formFileId, formFileName, formMime, files.form);
      fileInfoCache.delete(formFileId);
    }

    // A new set of property photos is a full replace (matches the old
    // single-photo edit semantics) — old photos are trashed, not permanently
    // deleted, so a mistaken edit is still recoverable from Drive's trash.
    let propertyFileId = row.propertyFileId;
    const propertyPhotos = collectPropertyFiles(files);
    if (propertyPhotos.length > MAX_PROPERTY_PHOTOS) throw new Error("Maksimal " + MAX_PROPERTY_PHOTOS + " foto property.");
    if (propertyPhotos.length) {
      propertyPhotos.forEach((p) => {
        if (!isRasterImageMime(p.mime)) throw new Error("Foto property harus berupa gambar (JPG, PNG, WEBP atau HEIC).");
      });

      const meta = await drive.getFile(propertyFileId, "id,mimeType,parents");
      let propertyFolderId;
      if (meta.mimeType === FOLDER_MIME) {
        propertyFolderId = propertyFileId;
        const children = await drive.listChildren(propertyFolderId);
        for (const child of children) {
          await drive.trashFile(child.id);
          fileInfoCache.delete(child.id);
        }
      } else {
        // Legacy row from before multi-photo support: propertyFileId is a
        // plain file sitting directly in the submission's date folder —
        // trash it, create the photos subfolder alongside it, and migrate
        // the sheet cell to point at the new folder from now on.
        await drive.trashFile(propertyFileId);
        fileInfoCache.delete(propertyFileId);
        const parentId = (meta.parents || [])[0];
        const propertyFolder = await drive.getOrCreateChildFolder(parentId, PROPERTY_PHOTOS_FOLDER_NAME);
        propertyFolderId = propertyFolder.id;
      }

      for (let i = 0; i < propertyPhotos.length; i++) {
        const p = propertyPhotos[i];
        const name = "property" + (i + 1) + "." + extFromMime(p.mime, "jpg");
        await drive.uploadFile(propertyFolderId, name, p.mime, p.buf);
      }

      propertyFileId = propertyFolderId;
    }

    const narasi = fields.narasi != null ? String(fields.narasi).trim() : row.narasi;
    const nowIso = new Date().toISOString();

    // The reviewer's feedback stays, so the next review shows what was
    // asked for ("Dikirim ulang" in Review Form).
    await updateRow(row, {
      formFileId, formFileName, formMime, propertyFileId,
      narasi, status: "pending", feedback: row.feedback || "", dateUpdated: nowIso
    });

    // row.status was captured before this update — "revisi" here means the
    // agent is resending after adminkantor's feedback, the one case worth a
    // fresh notification; a plain in-progress edit (still "pending") isn't.
    if (row.status === "revisi") {
      push.notifyAdminKantor({
        title: "Form Listing Direvisi Ulang",
        body: row.judul || (agent.nama || kodeAgen),
        url: "/form-listing-review"
      }).catch(() => {});
    }

    return { ok: true, status: "pending" };
  });
}

module.exports = {
  submitOneForm,
  listForAgent,
  listForAdmin,
  giveFeedback,
  markDone,
  editSubmission,
  resolvePropertyPhotos,
  openAuthorizedFile,
  warmWaitingSubmissions,
  findRowsByFileRefs,
  listRows,
  requireOpenForInput,
  FORM_LISTING_FOLDER_NAME
};
