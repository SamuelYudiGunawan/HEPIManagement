"use strict";

const crypto = require("crypto");
const zlib = require("zlib");
const sheets = require("./sheets");
const store = require("./propertyStore");
const drive = require("./drive");
const agents = require("./agents");
const parser = require("./parser");
const { isRasterImageMime } = require("./imageTypes");
const supportDb = require("./supportDb");
const dates = require("./dates");
const { writeMutex } = require("./lock");
const {
  SHEET_NAMES,
  PROPERTY_HEADERS,
  LISTING_TIPE_CODE,
  CACHE_DAILY_RESET_HOUR,
  CACHE_DAILY_RESET_MINUTE,
  TZ,
  ROOT_FOLDER_ID
} = require("./config");

let listingsCache = { at: 0, data: null };
let listingsLoadPromise = null;

function invalidateListings() {
  listingsCache = { at: 0, data: null };
}

function padRow(row, len) {
  const out = Array.isArray(row) ? row.slice() : [];
  while (out.length < len) out.push("");
  return out;
}

// Header row first, then one array of cells per listing (Sheets or MySQL,
// see propertyStore.js).
async function getPropertyRows() {
  return store.readRows();
}

function buildPropertyState(values) {
  const state = {
    byFileId: {},
    byFileName: {},
    soldByFileId: {},
    hotByFileId: {},
    hotMarkedAtByFileId: {},
    lastUpdatedByFileId: {},
    lastRow: values.length
  };
  for (let i = 1; i < values.length; i++) {
    const row = padRow(values[i], PROPERTY_HEADERS.length);
    const rowNumber = i + 1;
    const fileId = String(row[0] || "").trim();
    const fileName = String(row[1] || "").trim();
    const sold = String(row[22] || "").trim();
    const hot = String(row[25] || "").trim();
    const hotMarkedAt = String(row[26] || "").trim();
    const lastUpdated = String(row[27] || "").trim();
    if (fileId) {
      state.byFileId[fileId] = rowNumber;
      state.soldByFileId[fileId] = sold;
      state.hotByFileId[fileId] = hot;
      state.hotMarkedAtByFileId[fileId] = hotMarkedAt;
      state.lastUpdatedByFileId[fileId] = lastUpdated;
    }
    if (fileName) state.byFileName[fileName] = rowNumber;
  }
  return state;
}

function rowDataFrom(params, oldSold, oldHot, oldHotMarkedAt, oldLastUpdated) {
  const data = params.data || {};
  return [
    params.fileId,
    params.fileName,
    data.kategori || "",
    data.tipe || "",
    data.area || "",
    Number(data.harga || 0),
    data.luasTanah || "",
    data.luasBangunan || "",
    data.kamarTidur || "",
    data.kamarMandi || "",
    data.listrik || "",
    data.sumberAir || "",
    data.furnished || "",
    data.fullBangunan || "",
    data.hadap || "",
    data.garasi || "",
    data.sertifikat || "",
    data.kontak || "",
    data.agen || "",
    data.bulanTahun || "",
    params.thumbnail || "",
    params.folderLink || "#",
    oldSold || "",
    params.dateCreated || "",
    Number(data.hargaPerM2 || 0),
    oldHot || "",
    oldHotMarkedAt || "",
    params.lastUpdated || oldLastUpdated || ""
  ];
}

// Columns a re-read of the narrative may change on a listing that already
// exists. Everything else belongs to the app once the listing is in:
// SOLD/HOT, the active photo (revisions replace it), the agent (the office
// may reassign it), the creation date and last_updated.
const NARRATIVE_COLUMNS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 19, 24];
const COL = { kontak: 17, agen: 18, thumbnail: 20, folderLink: 21, dateCreated: 23, lastUpdated: 27 };

function mergeImportedRow(current, parsed, params) {
  const row = padRow(current, PROPERTY_HEADERS.length).slice();
  NARRATIVE_COLUMNS.forEach((col) => { row[col] = parsed[col]; });

  // The stored agent stays (a reassignment must survive the weekly scan)
  // unless it is empty or no longer a known agent; the phone number is
  // refreshed when the narrative names the same agent.
  const known = params.knownAgents;
  const currentAgen = String(row[COL.agen] || "").trim();
  const parsedAgen = String(parsed[COL.agen] || "").trim();
  const agenUsable = currentAgen && (!known || known.has(currentAgen.toLowerCase()));
  if (!agenUsable) {
    row[COL.agen] = parsed[COL.agen];
    row[COL.kontak] = parsed[COL.kontak];
  } else if (parsedAgen && currentAgen.toLowerCase() === parsedAgen.toLowerCase()) {
    row[COL.kontak] = parsed[COL.kontak];
  }

  // The active photo stays while it is still in the listing folder (every
  // active photo lives there: Input Listing, revisions and the import all
  // put it there). A photo that is gone is replaced by the folder's pick.
  const currentThumb = String(row[COL.thumbnail] || "").trim();
  const folderImages = params.folderImageIds;
  const thumbGone = currentThumb && folderImages && !folderImages.has(currentThumb);
  if ((!currentThumb || thumbGone) && parsed[COL.thumbnail]) row[COL.thumbnail] = parsed[COL.thumbnail];

  if (parsed[COL.folderLink] && parsed[COL.folderLink] !== "#") row[COL.folderLink] = parsed[COL.folderLink];
  if (!String(row[COL.dateCreated] || "").trim()) row[COL.dateCreated] = parsed[COL.dateCreated];
  if (params.lastUpdated) row[COL.lastUpdated] = params.lastUpdated;
  return row;
}

// Adds a listing, or refreshes an existing one from its narrative. Optional
// params: knownAgents (Set of lowercase agent names/codes), folderImageIds
// (Set of image file IDs in the listing folder), lastUpdated.
async function upsertFast(params, values, state) {
  const fileId = String(params.fileId || "").trim();
  const fileName = String(params.fileName || "").trim();
  if (!fileId) return;

  const rowNumber = state.byFileId[fileId] || 0;
  const parsed = rowDataFrom(params, "", "", "", "");
  let stored;
  let storedRow;

  if (!rowNumber) {
    storedRow = await store.appendRow(parsed, values);
    stored = parsed;
  } else {
    stored = await store.updateRowWith(rowNumber, fileId,
      (current) => mergeImportedRow(current, parsed, params), values);
    storedRow = rowNumber;
  }

  state.byFileId[fileId] = storedRow;
  if (fileName) state.byFileName[fileName] = storedRow;
  state.soldByFileId[fileId] = String(stored[22] || "");
  state.hotByFileId[fileId] = String(stored[25] || "");
  state.hotMarkedAtByFileId[fileId] = String(stored[26] || "");
  state.lastUpdatedByFileId[fileId] = String(stored[27] || "");
  if (!rowNumber) state.lastRow = storedRow;
  values[storedRow - 1] = stored;
}

// Lowercase names and codes of every agent in the agent data.
function knownAgentSet(agentDatabase) {
  const set = new Set();
  Object.values(agentDatabase || {}).forEach((a) => {
    if (a && a.nama) set.add(String(a.nama).toLowerCase().trim());
    if (a && a.kode) set.add(String(a.kode).toLowerCase().trim());
  });
  return set;
}

function listingsCacheStillFresh() {
  if (!listingsCache.data) return false;
  const expiresAt = dates.nextDailyBoundary(listingsCache.at, CACHE_DAILY_RESET_HOUR, CACHE_DAILY_RESET_MINUTE, TZ);
  return Date.now() < expiresAt;
}

// With LISTING_STORAGE=mysql the cached list is checked against the table on
// every use (one small query, see propertyStore.fingerprint) and against the
// agent data it was built from, so it stays current even when another app
// process changed listings or agents. With Sheets the cache is refreshed only
// by this process's own writes and the daily reset, and callers that must see
// edits made directly in the sheet pass force.
function cacheIsChecked() {
  return store.enabled();
}

async function cachedListingsStillValid() {
  const cache = listingsCache;
  if (!cache.data) return null;
  const [fingerprint, agentData] = await Promise.all([
    store.fingerprint(),
    agents.getAgentDataFromSheet()
  ]);
  if (listingsCache !== cache || cache.fingerprint !== fingerprint) return null;
  if (agentData !== cache.agentData) {
    // The agent cache reloads on a timer; only a real change matters.
    if (JSON.stringify(agentData) !== cache.agentKey) return null;
    cache.agentData = agentData;
  }
  return cache.data;
}

async function getListings(force) {
  if (!force && listingsCacheStillFresh()) {
    if (!cacheIsChecked()) return listingsCache.data;
    const valid = await cachedListingsStillValid();
    if (valid) return valid;
  }
  if (listingsLoadPromise) return listingsLoadPromise;
  listingsLoadPromise = (async function() {
    // Read before the rows: a change made in between then only causes one
    // extra reload, never a stale list that looks current.
    const fingerprint = cacheIsChecked() ? await store.fingerprint() : null;
    const values = await getPropertyRows();
    if (values.length < 2) {
      listingsCache = { at: Date.now(), data: [], fingerprint };
      return [];
    }
    const headers = (values[0] || []).map((h) => String(h).trim());
    const agentData = await agents.getAgentDataFromSheet();
    const knownAgentIdentifiers = new Set();
    const inactiveNames = new Set();
    const inactiveCodes = new Set();
    // The "agen" column on a listing row holds the agent's NAME (parser.js
    // falls back to storing the code there only if the name lookup failed at
    // import time) — this map lets the frontend search by kode agen too, by
    // resolving whichever identifier is stored back to a real agent code.
    const kodeByIdentifier = {};
    Object.values(agentData).forEach((a) => {
      if (a.nama) knownAgentIdentifiers.add(a.nama.toLowerCase().trim());
      if (a.kode) knownAgentIdentifiers.add(a.kode.toLowerCase().trim());
      if (a.nama) kodeByIdentifier[a.nama.toLowerCase().trim()] = a.kode;
      if (a.kode) kodeByIdentifier[a.kode.toLowerCase().trim()] = a.kode;
      if (a.active === "tidak") {
        if (a.nama) inactiveNames.add(a.nama.toLowerCase().trim());
        if (a.kode) inactiveCodes.add(a.kode.toLowerCase().trim());
      }
    });

    const list = values.slice(1).map((row) => {
      const obj = {};
      headers.forEach((h, i) => { obj[h] = row[i]; });
      return {
        fileId: obj.file_id || "",
        fileName: obj.file_name || "",
        kategori: obj.kategori || "",
        tipe: obj.tipe || "",
        area: obj.area || "",
        harga: Number(obj.harga) || 0,
        hargaPerM2: Number(obj.harga_per_m2) || 0,
        luasTanah: obj.luas_tanah || "",
        luasBangunan: obj.luas_bangunan || "",
        kamarTidur: obj.kamar_tidur || "",
        kamarMandi: obj.kamar_mandi || "",
        listrik: obj.listrik || "",
        sumberAir: obj.sumber_air || "",
        furnished: obj.furnished || "",
        fullBangunan: obj.full_bangunan || "",
        hadap: obj.hadap || "",
        garasi: obj.garasi || "",
        sertifikat: obj.sertifikat || "",
        agen: obj.agen || "",
        kodeAgen: kodeByIdentifier[String(obj.agen || "").toLowerCase().trim()] || "",
        kontak: String(obj.kontak || ""),
        bulanTahun: dates.formatBulanTahunForFrontend(obj.bulantahun),
        thumbnail: obj.thumbnail || "",
        folderLink: obj.folder_link || "#",
        sold: obj.sold || "",
        hot: obj.hot || "",
        hotMarkedAt: obj.tanggal_ditandai_hot || "",
        dateCreated: dates.dateCreatedMs(obj.date_created),
        lastUpdated: dates.dateCreatedMs(obj.last_updated)
      };
    }).filter((item) => {
      const agenLower = String(item.agen || "").toLowerCase().trim();
      if (!agenLower || !knownAgentIdentifiers.has(agenLower)) return false;
      return !inactiveNames.has(agenLower) && !inactiveCodes.has(agenLower);
    });

    listingsCache = { at: Date.now(), data: list, fingerprint, agentData, agentKey: JSON.stringify(agentData) };
    return list;
  })().finally(function() {
    listingsLoadPromise = null;
  });
  return listingsLoadPromise;
}

// /api/listings body: the list without fields the page never shows,
// serialized and gzipped once per list version, with an ETag so a browser
// that already has this version gets a 304 instead of the whole list.
const CLIENT_OMIT_FIELDS = ["listrik", "sumberAir", "fullBangunan", "garasi", "sertifikat"];
let listingsPayload = { data: null, value: null };

async function getListingsPayload() {
  const data = await getListings();
  if (listingsPayload.data === data && listingsPayload.value) return listingsPayload.value;
  const json = JSON.stringify((data || []).map((item) => {
    const out = Object.assign({}, item);
    CLIENT_OMIT_FIELDS.forEach((key) => { delete out[key]; });
    return out;
  }));
  const etag = '"l-' + crypto.createHash("sha1").update(json).digest("base64url").slice(0, 24) + '"';
  const gzip = await new Promise((resolve, reject) => {
    zlib.gzip(json, { level: 6 }, (err, buf) => (err ? reject(err) : resolve(buf)));
  });
  // Brotli is about a quarter smaller than gzip for this list; made once
  // per list version like the gzip copy (a few tens of ms).
  const br = await new Promise((resolve, reject) => {
    zlib.brotliCompress(json, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(json)
      }
    }, (err, buf) => (err ? reject(err) : resolve(buf)));
  });
  const value = { json, etag, gzip, br };
  listingsPayload = { data, value };
  return value;
}

// LOG SOLD / LOG HOT stay in Sheets and are written after the listing itself
// changed, without holding up the response; a failed log row is only logged.
function logInBackground(label, work) {
  Promise.resolve().then(work).catch((err) => {
    console.error(label + " failed: " + (err && err.message ? err.message : String(err)));
  });
}

async function logSold(namaAgen, kodeAgen, fileId, namaListing, aksi) {
  await sheets.ensureLogSoldSheet();
  await sheets.appendValues(SHEET_NAMES.LOG_SOLD, [[
    new Date().toISOString(),
    namaAgen || "",
    kodeAgen || "",
    fileId || "",
    namaListing || "",
    aksi || "SOLD"
  ]]);
}

const SOLD_COL = PROPERTY_HEADERS.indexOf("sold");
const HOT_COL = PROPERTY_HEADERS.indexOf("hot");
const HOT_AT_COL = PROPERTY_HEADERS.indexOf("tanggal_ditandai_hot");
const AGEN_COL = PROPERTY_HEADERS.indexOf("agen");
const NAME_COL = PROPERTY_HEADERS.indexOf("file_name");

// MySQL writes lock the row itself; the in-process lock is only needed for
// the Sheets backend.
function listingWrite(fn) {
  return store.enabled() ? fn() : writeMutex.run(fn);
}

// The state the page asked for: true (set), false (clear) or null (old
// pages that do not say; the state is flipped as before).
function wantedFlag(value, onWord, offWord) {
  const v = String(value == null ? "" : value).toUpperCase().trim();
  if (v === onWord || v === "YA" || v === "TRUE") return true;
  if (v === offWord || v === "TIDAK" || v === "FALSE") return false;
  return null;
}

function rowCopy(target) {
  const values = [];
  values[target.rowNumber - 1] = target.header.map((h) => target.obj[h]);
  return values;
}

function normalizeAgentIdentity(value) {
  return String(value || "")
    .trim()
    .toLocaleLowerCase("id-ID")
    .replace(/\s+/g, " ");
}

// SOLD and TERSEWA are for the listing's own agent (pemilik is the row's
// "agen") and anyone with admin powers. A listing without an agent is open
// to every agent.
function canMarkSold(agent, pemilik) {
  if (agents.hasAdminPowers(agent)) return true;
  const owner = normalizeAgentIdentity(pemilik);
  return !owner || [agent.nama, agent.kode].map(normalizeAgentIdentity).indexOf(owner) >= 0;
}

// Sets SOLD (wanted "SOLD") or clears it ("UNSOLD"). The decision is made
// on the stored row inside its lock, so a repeated tap (for example after
// "Koneksi terlalu lama") or a page that is out of date cannot flip it back.
// opts.tersewa: the same flag on a Sewa listing (lib/rentals.js), written to
// LOG SOLD as TERSEWA / BATAL SEWA.
async function markAsSold(fileId, agentCode, wanted, opts) {
  const tersewa = !!(opts && opts.tersewa);
  fileId = String(fileId || "").trim();
  agentCode = String(agentCode || "").toUpperCase().trim();
  if (!fileId) throw new Error("File ID kosong.");
  const want = wantedFlag(wanted, "SOLD", "UNSOLD");

  return listingWrite(async () => {
    const currentAgent = await agents.requireAgent(agentCode);
    const target = await findPropertyRow(fileId);
    if (!target) throw new Error("Listing tidak ditemukan.");

    const namaLengkapAgenInput = currentAgent.nama || agentCode;
    let outcome = "";
    let wrote = false;
    let namaListing = "";
    await store.updateRowWith(target.rowNumber, fileId, (row) => {
      const currentlySold = String(row[SOLD_COL] || "").toUpperCase().trim() === "YA";
      const nextSold = want === null ? !currentlySold : want;
      namaListing = String(row[NAME_COL] || "").trim();
      outcome = nextSold ? "SOLD" : "UNSOLD";
      if (nextSold === currentlySold) return row;
      const pemilik = String(row[AGEN_COL] || "").trim();
      if (!canMarkSold(currentAgent, pemilik)) throw notListingAgentError(pemilik, nextSold, tersewa);
      row[SOLD_COL] = nextSold ? "YA" : "";
      wrote = true;
      return row;
    }, rowCopy(target));

    if (wrote) {
      const aksi = tersewa ? (outcome === "SOLD" ? "TERSEWA" : "BATAL SEWA") : outcome;
      logInBackground("LOG SOLD", () => logSold(namaLengkapAgenInput, agentCode, fileId, namaListing, aksi));
      invalidateListings();
    }
    return outcome;
  });
}

function notListingAgentError(pemilik, marking, tersewa) {
  const what = tersewa
    ? (marking ? "menandai TERSEWA." : "membatalkan sewa.")
    : (marking ? "menandai SOLD." : "membatalkan SOLD.");
  return new Error("No No No! Anda bukan pemilik listing ini. Hanya " + pemilik + " atau Admin yang bisa " + what);
}

// Sets HOT (wanted "HOT") or clears it ("UNHOT"), decided on the stored row
// like markAsSold.
async function markAsHot(fileId, agentCode, wanted) {
  fileId = String(fileId || "").trim();
  agentCode = String(agentCode || "").toUpperCase().trim();
  if (!fileId) throw new Error("File ID kosong.");
  const want = wantedFlag(wanted, "HOT", "UNHOT");

  return listingWrite(async () => {
    const currentAgent = await agents.requireHotManager(agentCode);
    const target = await findPropertyRow(fileId);
    if (!target) throw new Error("Listing tidak ditemukan.");

    let outcome = "";
    let wrote = false;
    let namaListing = "";
    const timestamp = new Date().toISOString();
    await store.updateRowWith(target.rowNumber, fileId, (row) => {
      const currentlyHot = String(row[HOT_COL] || "").toUpperCase().trim() === "YA";
      const nextHot = want === null ? !currentlyHot : want;
      namaListing = String(row[NAME_COL] || "");
      outcome = nextHot ? "HOT" : "UNHOT";
      if (nextHot === currentlyHot) return row;
      row[HOT_COL] = nextHot ? "YA" : "";
      // Keep the latest activation on Data Properti; unmarking HOT does not
      // erase it, while a later activation replaces it with its new timestamp.
      if (nextHot) row[HOT_AT_COL] = timestamp;
      wrote = true;
      return row;
    }, rowCopy(target));

    if (wrote) {
      const logRow = [timestamp, currentAgent.nama || "", currentAgent.kode || agentCode, fileId, namaListing, outcome];
      logInBackground("LOG HOT", async () => {
        await sheets.ensureLogHotSheet();
        await sheets.appendValues(SHEET_NAMES.LOG_HOT, [logRow]);
      });
      invalidateListings();
    }
    return outcome;
  });
}

// Generic row lookup by fileId, returning enough (rowNumber + header) for a
// caller to target any single column via sheets.colLetter — shared by the
// Revision Request apply step and reassignAgent below, so both write
// targeted single cells instead of a full-row rewrite via upsertFast.
async function findPropertyRow(fileId) {
  fileId = String(fileId || "").trim();
  if (!fileId) return null;
  const found = await store.findRow(fileId);
  if (!found) return null;
  const obj = {};
  found.header.forEach((h, idx) => { obj[h] = found.row[idx]; });
  return { rowNumber: found.rowNumber, header: found.header, obj };
}

// Active photo per listing, taken from the same listing cache the page was
// built from, so Share and Unduh do not read the whole Data Properti sheet on
// every tap. Listings that are not in the cache (for example an inactive
// agent's) fall back to a fresh sheet read.
let listingIndex = { list: null, map: null };

// One listing from the listing cache (by file ID), or null when it is not
// there (unknown ID, or an inactive agent's listing).
async function cachedListing(fileId) {
  const list = await getListings();
  if (listingIndex.list !== list) {
    const map = new Map();
    (list || []).forEach((item) => {
      const id = String(item.fileId || "").trim();
      if (id) map.set(id, item);
    });
    listingIndex = { list, map };
  }
  return listingIndex.map.get(String(fileId || "").trim()) || null;
}

async function cachedActivePhotoId(fileId) {
  const item = await cachedListing(fileId);
  return item ? String(item.thumbnail || "").trim() : "";
}

async function freshActivePhotoId(fileId) {
  const property = await findPropertyRow(fileId);
  if (!property) throw new Error("Listing tidak ditemukan.");
  const activePhotoId = String(property.obj.thumbnail || "").trim();
  if (!activePhotoId) throw new Error("ID foto aktif belum diisi di kolom thumbnail.");
  return activePhotoId;
}

async function openPhoto(photoId, withName) {
  const [file, meta] = await Promise.all([
    drive.openFileStream(photoId),
    withName ? drive.getFile(photoId, "id,name,mimeType").catch(() => null) : null
  ]);
  const mimeType = file.mimeType || String((meta && meta.mimeType) || "").toLowerCase();
  if (!isRasterImageMime(mimeType)) {
    file.stream.destroy();
    throw new Error("File pada ID foto aktif bukan gambar.");
  }
  return {
    photoId,
    stream: file.stream,
    size: file.size,
    mimeType,
    name: meta && meta.name ? meta.name : ""
  };
}

// Opens the listing's active photo as a stream: { photoId, stream, size,
// mimeType, name }. name is only looked up when opts.withName is set.
async function openActiveListingPhoto(fileId, opts) {
  fileId = String(fileId || "").trim();
  if (!fileId) throw new Error("File ID kosong.");
  const withName = !!(opts && opts.withName);
  const cachedId = await cachedActivePhotoId(fileId).catch(() => "");
  if (!cachedId) return openPhoto(await freshActivePhotoId(fileId), withName);
  try {
    return await openPhoto(cachedId, withName);
  } catch (err) {
    // The photo was replaced or deleted since the cache was built.
    if (drive.errorStatus(err) !== 404) throw err;
    const freshId = await freshActivePhotoId(fileId);
    if (freshId === cachedId) throw err;
    invalidateListings();
    return openPhoto(freshId, withName);
  }
}

// Bulk version of findPropertyRow for callers that need to look up many
// listings at once (e.g. enriching a whole revision queue) — one sheet read
// instead of one per row.
async function getPropertyIndexByFileId() {
  const values = await getPropertyRows();
  const header = values[0] || [];
  const fileIdCol = header.indexOf("file_id");
  const map = {};
  for (let i = 1; i < values.length; i++) {
    const row = values[i] || [];
    const fileId = String(row[fileIdCol] || "").trim();
    if (!fileId) continue;
    const obj = {};
    header.forEach((h, idx) => { obj[h] = row[idx]; });
    map[fileId] = obj;
  }
  return map;
}

async function updatePropertyField(fileId, fieldName, value) {
  const found = await findPropertyRow(fileId);
  if (!found) throw new Error("Listing tidak ditemukan.");
  const colIdx = found.header.indexOf(fieldName);
  if (colIdx === -1) throw new Error("Kolom tidak ditemukan: " + fieldName);
  await store.writeCells(found.rowNumber, String(fileId || "").trim(), colIdx, [value]);
  return found;
}

// Writes several columns of one listing at once (one row lock with MySQL,
// one row write with Sheets). fields: { columnName: value }.
async function updatePropertyFields(fileId, fields) {
  const names = Object.keys(fields || {});
  if (!names.length) return null;
  const found = await findPropertyRow(fileId);
  if (!found) throw new Error("Listing tidak ditemukan.");
  const cols = names.map((name) => {
    const col = PROPERTY_HEADERS.indexOf(name);
    if (col === -1) throw new Error("Kolom tidak ditemukan: " + name);
    return col;
  });
  return store.updateRowWith(found.rowNumber, String(fileId || "").trim(), (row) => {
    cols.forEach((col, i) => { row[col] = fields[names[i]]; });
    return row;
  }, rowCopy(found));
}

async function reparseListing(agentCode, fileId) {
  return writeMutex.run(async () => {
    await agents.requireListingEditor(agentCode);
    const target = await findPropertyRow(fileId);
    if (!target) throw new Error("Listing tidak ditemukan.");
    const file = await drive.getFile(fileId, "id,name,mimeType,createdTime");
    const text = await drive.getFileText(fileId, file.mimeType);
    const agentDatabase = await agents.getAgentDataFromSheet(true);
    const data = parser.extractData(text, file.name, target.obj.bulantahun, agentDatabase);
    // Only this row is touched, so the whole table is not read for it.
    const values = [];
    values[target.rowNumber - 1] = target.header.map((h) => target.obj[h]);
    const state = buildPropertyState([]);
    state.byFileId[fileId] = target.rowNumber;
    await upsertFast({
      fileId,
      fileName: file.name,
      data,
      thumbnail: target.obj.thumbnail || "",
      folderLink: target.obj.folder_link || "#",
      dateCreated: target.obj.date_created || file.createdTime || "",
      knownAgents: knownAgentSet(agentDatabase)
    }, values, state);
    invalidateListings();
    return { ok: true, fileId, harga: data.harga, luasTanah: data.luasTanah, luasBangunan: data.luasBangunan };
  });
}

async function reassignAgent(callerAgentCode, targetFileId, newKodeAgen) {
  await agents.requireAdminKantor(callerAgentCode);
  const newKode = String(newKodeAgen || "").toUpperCase().trim();
  if (!newKode) throw new Error("Pilih agen baru.");

  const agentMap = await agents.getAgentDataFromSheet();
  const newAgent = agentMap[newKode];
  if (!newAgent) throw new Error("Agen tidak ditemukan: " + newKode);

  return writeMutex.run(async () => {
    await updatePropertyField(targetFileId, "agen", newAgent.nama || newKode);
    await updatePropertyField(targetFileId, "kontak", newAgent.hp || "");
    invalidateListings();
    return { ok: true, agen: newAgent.nama || newKode, kontak: newAgent.hp || "" };
  });
}

// Listing rows store the agent's name and phone number. When Kelola Agen
// changes them, every listing of that agent gets the new values, so the
// listings stay visible (the list only shows known agent names) and the
// agent keeps ownership for SOLD and revisions. oldIdentities are the names
// or codes the rows may hold (the old name, the agent code).
async function updateAgentOnListings(oldIdentities, newName, newHp) {
  const lower = (v) => String(v || "").trim().toLowerCase();
  const ids = new Set((oldIdentities || []).map(lower).filter(Boolean));
  if (!ids.size || !String(newName || "").trim()) return 0;
  const KONTAK_COL = PROPERTY_HEADERS.indexOf("kontak");
  if (KONTAK_COL + 1 !== AGEN_COL) throw new Error("Kolom kontak/agen tidak berurutan.");
  return listingWrite(async () => {
    const values = await getPropertyRows();
    const updates = [];
    for (let i = 1; i < values.length; i++) {
      const row = padRow(values[i], PROPERTY_HEADERS.length);
      if (!ids.has(lower(row[AGEN_COL]))) continue;
      if (String(row[AGEN_COL]) === String(newName) && String(row[KONTAK_COL]) === String(newHp || "")) continue;
      updates.push({ rowNumber: i + 1, fileId: String(row[0] || "").trim(), colIndex: KONTAK_COL, cells: [String(newHp || ""), String(newName)] });
    }
    for (let i = 0; i < updates.length; i += 200) await store.writeCellsBatch(updates.slice(i, i + 200));
    if (updates.length) invalidateListings();
    return updates.length;
  });
}

// "Takedown" — removes a listing's row from "Data Properti" and remembers
// its file ID so the Drive import does not add it back. Does NOT touch the
// underlying Drive folder/files, so nothing is lost on Drive.
async function deleteListing(callerAgentCode, targetFileId) {
  await agents.requireAdminKantor(callerAgentCode);
  return writeMutex.run(async () => {
    const target = await findPropertyRow(targetFileId);
    if (!target) throw new Error("Listing tidak ditemukan.");
    // Remembered first, so the Drive import never adds it back, even when
    // deleting the row fails halfway.
    await supportDb.addTakedown(target.obj.file_id || targetFileId, target.obj.file_name, callerAgentCode);
    await store.deleteRow(target.rowNumber, String(targetFileId || "").trim());
    invalidateListings();
    return { ok: true };
  });
}

// Listing folders/files follow "<prefix> <area words...> <harga> <kodeAgen>[ (n)]"
// (see submitOneListing) — prefix is always the first token and kodeAgen is
// always the last, so the area (everything between prefix and the last two
// tokens) and the harga (second-to-last token) can each be swapped
// independently without disturbing the other or needing to know the other's
// current value.
function renameAreaInFolderName_(oldName, newArea) {
  let base = String(oldName || "");
  let dedupSuffix = "";
  const dedupMatch = base.match(/^(.*)(\s\(\d+\))$/);
  if (dedupMatch) {
    base = dedupMatch[1];
    dedupSuffix = dedupMatch[2];
  }
  const tokens = base.split(" ").filter(Boolean);
  if (tokens.length < 4) return null; // prefix + >=1 area word + harga + kodeAgen
  const newAreaTokens = parser.sanitizeDriveName_(newArea).split(" ").filter(Boolean);
  if (!newAreaTokens.length) return null;
  const prefix = tokens[0];
  const tailTokens = tokens.slice(tokens.length - 2);
  return [prefix].concat(newAreaTokens, tailTokens).join(" ") + dedupSuffix;
}

// Formats an already-parsed rupiah amount into the same compact token
// submitOneListing's hargaForTitle_ produces at creation time (e.g.
// 1500000000 -> "1,5M", 150000000 -> "150JT"). Deliberately NOT built from
// the revision's raw free-text price (e.g. "1,5 M nego") the way
// hargaForTitle_ would be — hargaForTitle_ only rewrites known unit words
// and leaves everything else (like "nego") in place, which would leak an
// extra token into the folder name and corrupt any later rename that
// assumes the last token is kodeAgen and the second-to-last is harga.
// Working from the number extractHarga_ already parsed out sidesteps that
// entirely: the output here can never contain stray words.
function formatHargaFolderToken_(harga) {
  const n = Number(harga) || 0;
  if (n <= 0) return "";
  if (n >= 1000000000) {
    const rounded = Math.round((n / 1000000000) * 100) / 100;
    return String(rounded).replace(".", ",") + "M";
  }
  if (n >= 1000000) return String(Math.round(n / 1000000)) + "JT";
  return String(Math.round(n));
}

function renameHargaInFolderName_(oldName, hargaNumber) {
  let base = String(oldName || "");
  let dedupSuffix = "";
  const dedupMatch = base.match(/^(.*)(\s\(\d+\))$/);
  if (dedupMatch) {
    base = dedupMatch[1];
    dedupSuffix = dedupMatch[2];
  }
  const tokens = base.split(" ").filter(Boolean);
  if (tokens.length < 4) return null; // prefix + >=1 area word + harga + kodeAgen
  const newHargaToken = formatHargaFolderToken_(hargaNumber);
  if (!newHargaToken) return null;
  const kodeAgenTok = tokens[tokens.length - 1];
  const areaTokens = tokens.slice(0, tokens.length - 2);
  return areaTokens.concat([newHargaToken, kodeAgenTok]).join(" ") + dedupSuffix;
}

// Shared by renameListingFolderForArea/renameListingFolderForHarga: given a
// listing's fileId and a function to compute its new folder name from the
// current one, renames the folder plus its narrative and named photos. The .txt and
// thumbnail are looked up by their actual Drive file ID (row.fileId / the
// sheet's thumbnail column) rather than by guessing from the folder name,
// so they're renamed unconditionally to match — this self-heals listings
// whose folder was already renamed by hand before this existed (a real case
// seen in production: folder said "Sendangmulyo", sheet/.txt still said
// "Nusa Indah"). Only the folder-name parse itself can bail out (returns
// null) if the current folder name no longer fits the "<prefix> <area>
// <harga> <kodeAgen>" convention at all — in that case this is skipped and
// the caller's sheet/narrative update is unaffected.
async function renameListingFolder_(fileId, computeNewName) {
  try {
    const txtFile = await drive.getFile(fileId, "id,name,parents");
    const folderId = (txtFile.parents || [])[0];
    if (!folderId) return { renamed: false };

    // Some older listings (from before Jual/Sewa versions got their own
    // separate folders) still share one Drive folder between two listings'
    // worth of files — renaming it based on just one of those listings'
    // new area/harga would silently rename it out from under the other.
    // Bail out rather than guess whenever more than one narrative file
    // lives alongside this one in the same folder.
    const siblings = await drive.listChildren(folderId);
    const narrativeCount = siblings.filter((f) =>
      f.mimeType === "text/plain" || drive.isGoogleDocMime(f.mimeType)
    ).length;
    if (narrativeCount > 1) return { renamed: false, reason: "shared folder" };

    const folder = await drive.getFile(folderId, "id,name");
    const oldFolderName = folder.name;
    const newFolderName = computeNewName(oldFolderName);
    if (!newFolderName) return { renamed: false };

    if (newFolderName !== folder.name) {
      await drive.renameFile(folderId, newFolderName);
    }

    const txtExt = (txtFile.name.match(/\.[a-z0-9]+$/i) || [".txt"])[0];
    const newTxtName = newFolderName + txtExt;
    if (txtFile.name !== newTxtName) {
      await drive.renameFile(fileId, newTxtName);
      await updatePropertyField(fileId, "file_name", newTxtName);
    }

    const target = await findPropertyRow(fileId);
    const thumbId = target && target.obj && target.obj.thumbnail;
    if (thumbId) {
      const activePhoto = await drive.getFile(thumbId, "id,name,parents");
      if ((activePhoto.parents || []).includes(folderId)) {
        const photoExt = (activePhoto.name.match(/\.[a-z0-9]+$/i) || [".png"])[0];
        const originalSuffix = / - Original\.[a-z0-9]+$/i.test(activePhoto.name) ? " - Original" : "";
        const newPhotoName = newFolderName + originalSuffix + photoExt;
        if (activePhoto.name !== newPhotoName) {
          await drive.renameFile(thumbId, newPhotoName);
        }
      }
    }

    // Keep the separately stored full-resolution source discoverable after a
    // listing rename. The current thumbnail ID may later point to a revision
    // file in another folder; this sibling remains the source for new uploads.
    for (const sibling of siblings) {
      if (thumbId && sibling.id === thumbId) continue;
      const originalMatch = String(sibling.name || "").match(/\.(png|jpg|jpeg|webp|gif|heic|heif|avif|bmp|tif|tiff)$/i);
      if (!originalMatch || !parser.isImageName_(sibling.name)) continue;
      const originalBase = String(sibling.name).slice(0, -originalMatch[0].length);
      if (originalBase !== oldFolderName + " - Original") continue;
      await drive.renameFile(sibling.id, newFolderName + " - Original" + originalMatch[0]);
    }

    return { renamed: true, folderName: newFolderName };
  } catch (e) {
    return { renamed: false, error: e.message || String(e) };
  }
}

async function renameListingFolderForArea(fileId, newArea) {
  return renameListingFolder_(fileId, (oldName) => renameAreaInFolderName_(oldName, newArea));
}

async function renameListingFolderForHarga(fileId, hargaNumber) {
  return renameListingFolder_(fileId, (oldName) => renameHargaInFolderName_(oldName, hargaNumber));
}

// Narratives are read for listings only: the app's Google account can open
// far more than listing files, so an ID that is not a listing is refused.
// The text is kept for 10 minutes per listing version (its last_updated,
// which a saved revision changes), so a revision saved by any app process
// shows at once while repeated views skip two Drive calls.
const NARRATIVE_TTL_MS = 10 * 60 * 1000;
const NARRATIVE_MAX = 300;
const narrativeCache = new Map();

async function narrativeVersion(fileId) {
  const item = await cachedListing(fileId);
  if (item) return String(item.lastUpdated || "");
  const row = await findPropertyRow(fileId);
  if (!row) return null;
  return String(dates.dateCreatedMs(row.obj.last_updated) || "");
}

async function getNarrativeText(fileId) {
  const id = String(fileId || "").trim();
  try {
    const version = /^[A-Za-z0-9_-]{1,128}$/.test(id) ? await narrativeVersion(id) : null;
    if (version === null) return { success: false, error: "Listing tidak ditemukan." };
    const key = id + "|" + version;
    const hit = narrativeCache.get(key);
    if (hit && Date.now() - hit.at < NARRATIVE_TTL_MS) return { success: true, content: hit.content };
    const file = await drive.getFile(id, "id,name,mimeType");
    const isGoogleDoc = drive.isGoogleDocMime(file.mimeType);
    // Trust the actual mimeType Drive reports rather than the filename — a
    // narrative file that got manually renamed without its .txt extension
    // (a real case seen in production) is still genuinely text/plain and
    // perfectly readable; requiring the extension too was an unnecessary
    // second check that only made renaming mistakes elsewhere worse.
    if (!isGoogleDoc && file.mimeType !== "text/plain") {
      return { success: false, error: "Bukan file teks" };
    }
    const content = await drive.getFileText(id, file.mimeType);
    narrativeCache.delete(key);
    narrativeCache.set(key, { content, at: Date.now() });
    while (narrativeCache.size > NARRATIVE_MAX) narrativeCache.delete(narrativeCache.keys().next().value);
    return { success: true, content };
  } catch (e) {
    return { success: false, error: e.message || String(e) };
  }
}

async function getActiveAgentsForListing(agentCode) {
  await agents.requireListingEditor(agentCode);
  const all = await agents.getAgentDataFromSheet();
  const list = [];
  Object.keys(all).forEach((kode) => {
    const a = all[kode];
    if (!agents.isAgentActive(a)) return;
    list.push({
      kode: String(a.kode || kode),
      nama: String(a.nama || a.kode || kode),
      hp: String(a.hp || "")
    });
  });
  list.sort((a, b) => String(a.nama).localeCompare(String(b.nama), "id"));
  return list;
}

function decodeImageBuffer(raw, fallbackBuf) {
  if (fallbackBuf && Buffer.isBuffer(fallbackBuf) && fallbackBuf.length) return fallbackBuf;
  const b64 = parser.stripDataUrl_(raw);
  if (!b64) return null;
  try {
    return Buffer.from(b64, "base64");
  } catch (e) {
    return null;
  }
}

async function submitOneListing(agentCode, payload, files) {
  payload = payload || {};
  files = files || {};

  return writeMutex.run(async () => {
    await agents.requireListingEditor(agentCode);

    const kategori = String(payload.kategori || "").trim();
    const tipe = String(payload.tipe || "").trim();
    const daerah = parser.sanitizeDriveName_(payload.daerah);
    const harga = parser.sanitizeDriveName_(parser.hargaForTitle_(payload.harga));
    const kodeAgen = String(payload.kodeAgen || "").toUpperCase().trim();
    const tipeCode = LISTING_TIPE_CODE[tipe];

    if (kategori !== "Jual" && kategori !== "Sewa") throw new Error("Pilih Jual atau Sewa.");
    if (!tipeCode) throw new Error("Pilih tipe properti.");
    if (!daerah) throw new Error("Isi nama daerah.");
    if (!harga) throw new Error("Isi harga.");
    if (!kodeAgen) throw new Error("Pilih agen.");

    const agentMap = await agents.getAgentDataFromSheet();
    const listingAgent = agentMap[kodeAgen];
    if (!listingAgent) throw new Error("Agen tidak ditemukan: " + kodeAgen);
    if (!agents.isAgentActive(listingAgent)) throw new Error("Agen nonaktif: " + kodeAgen);

    const thumbBytes = decodeImageBuffer(payload.thumbBase64, files.thumb);
    const origBytes = decodeImageBuffer(payload.origBase64, files.orig);
    if (!thumbBytes) throw new Error("Upload thumbnail.");
    if (!origBytes) throw new Error("Upload foto original.");

    const prefix = (kategori === "Sewa" ? "S" : "J") + tipeCode;
    const baseName = parser.sanitizeDriveName_(prefix + " " + daerah + " " + harga + " " + kodeAgen);
    if (!baseName) throw new Error("Nama folder listing tidak valid.");

    const selectedMonth = String(payload.bulanTahun || "").trim();
    let monthName;
    if (selectedMonth) {
      const monthMatch = selectedMonth.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
      if (!monthMatch) throw new Error("Pilih bulan dan tahun folder.");
      monthName = dates.bulanTahunFolderName(Number(monthMatch[1]), Number(monthMatch[2]));
    } else {
      monthName = dates.currentBulanTahunFolderName();
    }
    const monthFolder = await drive.getOrCreateChildFolder(ROOT_FOLDER_ID, monthName);
    const listingFolder = await drive.createUniqueListingFolder(monthFolder.id, baseName);
    const folderName = listingFolder.name;

    const fields = {
      kategori,
      tipe,
      daerah: String(payload.daerah || "").replace(/\s+/g, " ").trim(),
      harga: String(payload.harga || "").replace(/\s+/g, " ").trim(),
      nego: !!payload.nego,
      luasTanah: String(payload.luasTanah || "").trim(),
      luasBangunan: String(payload.luasBangunan || "").trim(),
      kamarTidur: String(payload.kamarTidur || "").trim(),
      kamarMandi: String(payload.kamarMandi || "").trim(),
      listrik: String(payload.listrik || "").trim(),
      air: String(payload.air || "").trim(),
      sertifikat: String(payload.sertifikat || "").trim(),
      hadap: String(payload.hadap || "").trim(),
      furnished: String(payload.furnished || "").trim(),
      garasi: String(payload.garasi || "").trim(),
      carport: String(payload.carport || "").trim(),
      fullBangunan: payload.fullBangunan === true || payload.fullBangunan === "true" || payload.fullBangunan === "1",
      narasi: String(payload.narasi || "").trim()
    };

    let narrative = "";
    const useOwn = payload.useOwnNarrative === true || payload.useOwnNarrative === "true";
    if (useOwn) {
      const raw = String(payload.ownNarrative || "").trim();
      if (!raw) throw new Error("Tempel narasi sendiri dulu.");
      narrative = raw;
    } else {
      const edited = String(payload.autoNarrative || "").trim();
      narrative = edited || parser.buildListingNarrative_(fields, listingAgent);
    }

    const txtFile = await drive.uploadFile(
      listingFolder.id,
      folderName + ".txt",
      "text/plain",
      Buffer.from(narrative, "utf8")
    );

    const thumbMime = String(payload.thumbMime || (files.thumbMime) || "image/jpeg").split(";")[0] || "image/jpeg";
    const origMime = String(payload.origMime || (files.origMime) || "image/jpeg").split(";")[0] || "image/jpeg";
    if (!isRasterImageMime(thumbMime) || !isRasterImageMime(origMime)) {
      throw new Error("Foto harus berupa gambar (JPG, PNG, WEBP atau HEIC).");
    }
    const thumbExt = parser.normalizeImageExt_(payload.thumbExt, thumbMime);
    const origExt = parser.normalizeImageExt_(payload.origExt, origMime);

    const thumbFile = await drive.uploadFile(listingFolder.id, folderName + "." + thumbExt, thumbMime, thumbBytes);
    await drive.shareAnyoneReader(thumbFile.id);
    await drive.uploadFile(
      listingFolder.id,
      folderName + " - Original." + origExt,
      origMime,
      origBytes
    );
    // Data Properti points to the edited/design photo; the untouched upload is
    // kept separately with a "- Original" suffix for quality preservation.

    // A brand-new file ID: in MySQL the row is simply added, without
    // reading the whole table first.
    const values = store.enabled() ? [] : await getPropertyRows();
    const state = buildPropertyState(values);
    const data = parser.extractData(narrative, txtFile.name, monthName, agentMap);
    await upsertFast({
      fileId: txtFile.id,
      fileName: txtFile.name,
      data,
      thumbnail: thumbFile.id,
      folderLink: listingFolder.webViewLink || drive.folderWebUrl(listingFolder.id),
      dateCreated: txtFile.createdTime || new Date().toISOString()
    }, values, state);

    invalidateListings();
    return {
      ok: true,
      folderName,
      folderUrl: listingFolder.webViewLink || drive.folderWebUrl(listingFolder.id),
      fileId: txtFile.id,
      bulanTahun: monthName
    };
  });
}

module.exports = {
  invalidateListings,
  cacheIsChecked,
  getPropertyRows,
  buildPropertyState,
  upsertFast,
  knownAgentSet,
  updateAgentOnListings,
  getListings,
  getListingsPayload,
  canMarkSold,
  notListingAgentError,
  markAsSold,
  markAsHot,
  getNarrativeText,
  cachedListing,
  getActiveAgentsForListing,
  submitOneListing,
  findPropertyRow,
  openActiveListingPhoto,
  reparseListing,
  getPropertyIndexByFileId,
  updatePropertyField,
  updatePropertyFields,
  reassignAgent,
  deleteListing,
  renameListingFolderForArea,
  renameListingFolderForHarga
};
