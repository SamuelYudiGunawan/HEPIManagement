"use strict";

const fs = require("fs");
const drive = require("./drive");
const listings = require("./listings");
const agents = require("./agents");
const parser = require("./parser");
const dates = require("./dates");
const supportDb = require("./supportDb");
const { importMutex, writeMutex } = require("./lock");
const { ROOT_FOLDER_ID, IMPORT_MAX_MS, DATA_DIR, IMPORT_STATE_FILE } = require("./config");

const noopLogger = { info: () => {}, warn: () => {}, error: () => {} };
let zeroPriceReparseRunning = false;

// The parts of import-state.json each job writes. A job saves only its own
// part on top of what is on disk, so the import and the zero-price reparse
// (possibly in different app processes) do not overwrite each other.
const IMPORT_KEYS = ["queue", "lastImportTime", "pendingImportAt", "queueMode", "lastFullScanDate", "importHeartbeatAt"];
const REPARSE_KEYS = ["zeroPriceReparse"];
// A running job writes a heartbeat at least this often; one that has been
// quiet for longer was stopped by a restart.
const HEARTBEAT_STALE_MS = 10 * 60 * 1000;

function readStateFile() {
  try {
    if (!fs.existsSync(IMPORT_STATE_FILE)) return {};
    const state = JSON.parse(fs.readFileSync(IMPORT_STATE_FILE, "utf8"));
    return state && typeof state === "object" ? state : {};
  } catch (e) {
    return {};
  }
}

function loadState() {
  const state = readStateFile();
  const zeroPriceJob = state.zeroPriceReparse;
  // A process restart kills the worker but leaves its last status on disk.
  // Mark that job interrupted so Monitor Import enables a retry; a job
  // another app process is still running keeps its heartbeat fresh.
  const heartbeat = zeroPriceJob && Date.parse(zeroPriceJob.heartbeatAt || zeroPriceJob.startedAt || "");
  const stale = !heartbeat || Date.now() - heartbeat > HEARTBEAT_STALE_MS;
  if (!zeroPriceReparseRunning && zeroPriceJob && zeroPriceJob.running && stale) {
    zeroPriceJob.running = false;
    zeroPriceJob.currentFileName = "";
    zeroPriceJob.completedAt = new Date().toISOString();
    zeroPriceJob.error = "Worker terhenti sebelum selesai. Jalankan Reparse Harga 0 lagi untuk mencoba listing yang masih 0.";
    try { saveState(state, REPARSE_KEYS); } catch (e) { /* shown again next time */ }
  }
  return state;
}

// keys: the parts of the state this caller owns (default: everything).
function saveState(state, keys) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  let next = state;
  if (Array.isArray(keys)) {
    next = readStateFile();
    keys.forEach((key) => {
      if (state[key] === undefined) delete next[key];
      else next[key] = state[key];
    });
  }
  // write-then-rename so a crash mid-write can't leave import-state.json
  // truncated/corrupted (a plain writeFileSync isn't atomic)
  const tmpFile = IMPORT_STATE_FILE + "." + process.pid + ".tmp";
  fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2));
  fs.renameSync(tmpFile, IMPORT_STATE_FILE);
}

function saveImportState(state) {
  state.importHeartbeatAt = new Date().toISOString();
  saveState(state, IMPORT_KEYS);
}

function saveReparseState(state) {
  if (state.zeroPriceReparse) state.zeroPriceReparse.heartbeatAt = new Date().toISOString();
  saveState(state, REPARSE_KEYS);
}

// A listing folder sits in its month folder ("Desember 2026"). The folder's
// own metadata already carries its parent, and the listing folders of one
// month share that parent, so each month name is looked up once per import
// run (two fewer Drive calls for most folders).
const monthNameCache = new Map();

async function getMonthFolderName(folderMeta) {
  try {
    const parents = (folderMeta && folderMeta.parents) || [];
    if (!parents.length) return "";
    const parentId = parents[0];
    if (monthNameCache.has(parentId)) return monthNameCache.get(parentId);
    const parent = await drive.getFile(parentId, "id,name");
    const name = parent.name || "";
    monthNameCache.set(parentId, name);
    return name;
  } catch (e) {
    return (folderMeta && folderMeta.name) || "";
  }
}

async function scanFolderAssets(folderId, folderMeta) {
  const result = {
    txtFiles: [],
    thumbnailId: "",
    folderUrl: (folderMeta && folderMeta.webViewLink) || drive.folderWebUrl(folderId),
    subFolderIds: []
  };

  const files = await drive.listChildren(folderId);
  const images = [];

  files.forEach((f) => {
    const name = String(f.name || "");
    if (f.mimeType === "application/vnd.google-apps.folder") {
      result.subFolderIds.push(f.id);
      return;
    }
    // A narrative normally stays a plain .txt, but adminkantor sometimes
    // opens one with "Google Docs" to edit it, which converts the file in
    // place — its name can lose the ".txt" extension entirely, so this
    // also recognizes it by mimeType regardless of what it got renamed to.
    const isTxtByName = /\.txt$/i.test(name) && !/kata\s*kunci/i.test(name);
    const isConvertedGoogleDoc = drive.isGoogleDocMime(f.mimeType) && !/kata\s*kunci/i.test(name);
    if (isTxtByName || isConvertedGoogleDoc) {
      result.txtFiles.push(f);
      return;
    }
    if (parser.isImageName_(name)) images.push({ id: f.id, name });
  });

  result.images = images;
  result.imageIds = new Set(images.map((img) => img.id));
  result.thumbnailId = result.txtFiles.length ? pickThumbnail(images, result.txtFiles[0].name) : "";
  return result;
}

// The listing photo for a narrative, always the same pick for the same
// folder: the image named like the narrative (any image type), then a PNG,
// then any other image; the untouched "<name> - Original" upload only when
// there is nothing else.
function pickThumbnail(images, txtName) {
  if (!images.length) return "";
  const base = (name) => String(name || "").replace(/\.[^.]+$/, "").trim().toLowerCase();
  const isOriginal = (img) => / - original$/i.test(base(img.name));
  const sorted = images.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)));
  const txtBase = base(txtName);
  const sameName = sorted.filter((img) => base(img.name) === txtBase);
  if (sameName.length) {
    return (sameName.find((img) => /\.png$/i.test(img.name)) || sameName[0]).id;
  }
  const designed = sorted.filter((img) => !isOriginal(img));
  const pick = designed.find((img) => /\.png$/i.test(img.name)) || designed[0] || sorted[0];
  return pick.id;
}

async function processQueue(queue, state, start, log) {
  const agentDatabase = await agents.getAgentDataFromSheet(true);
  const knownAgents = listings.knownAgentSet(agentDatabase);
  const values = await listings.getPropertyRows();
  const propertyState = listings.buildPropertyState(values);
  // Listings the office took down are never added back from Drive.
  const takenDown = await supportDb.takedownIds();
  const lastImportTime = state.lastImportTime ? new Date(state.lastImportTime) : null;
  let processed = 0;

  while (queue.length > 0) {
    if (Date.now() - start > IMPORT_MAX_MS) {
      state.queue = queue;
      saveImportState(state);
      return { ok: true, stopped: true, remaining: queue.length, processed };
    }

    const folderId = queue.shift();
    let folderMeta;
    try {
      folderMeta = await drive.getFile(folderId, "id,name,webViewLink,parents");
    } catch (err) {
      log.warn({ folderId, err: err.message || String(err) }, "import: folder not found / access denied");
      continue;
    }

    const bulanTahun = await getMonthFolderName(folderMeta);
    const folderAssets = await scanFolderAssets(folderId, folderMeta);

    for (let i = 0; i < folderAssets.txtFiles.length; i++) {
      if (Date.now() - start > IMPORT_MAX_MS) {
        queue.unshift(folderId);
        state.queue = queue;
        saveImportState(state);
        return { ok: true, stopped: true, remaining: queue.length, processed };
      }

      const file = folderAssets.txtFiles[i];
      const fileId = file.id;
      const fileName = file.name;
      const alreadyExists = !!propertyState.byFileId[fileId];
      if (!alreadyExists && takenDown.has(fileId)) continue;
      const modified = file.modifiedTime ? new Date(file.modifiedTime) : null;
      if (alreadyExists && lastImportTime && modified && modified <= lastImportTime) {
        continue;
      }

      try {
        const text = await drive.getFileText(fileId, file.mimeType);
        const data = parser.extractData(text, fileName, bulanTahun, agentDatabase);
        await listings.upsertFast({
          fileId,
          fileName,
          data,
          thumbnail: pickThumbnail(folderAssets.images, fileName) || folderAssets.thumbnailId || "",
          folderLink: folderAssets.folderUrl || "#",
          dateCreated: file.createdTime || "",
          knownAgents,
          folderImageIds: folderAssets.imageIds
        }, values, propertyState);
        processed++;
        // invalidate right away instead of waiting for the whole queue to
        // drain — a big backlog can take several IMPORT_MAX_MS-bounded runs
        // to finish, and listings imported in an earlier run shouldn't sit
        // stale for that whole time just because the run got cut short
        listings.invalidateListings();
      } catch (e) {
        log.error({ fileName, err: e.message || String(e) }, "import: failed to process file");
      }
    }

    for (let j = 0; j < folderAssets.subFolderIds.length; j++) {
      queue.push(folderAssets.subFolderIds[j]);
    }
  }

  state.queue = [];
  state.lastImportTime = new Date().toISOString();
  state.pendingImportAt = 0;
  state.queueMode = "";
  saveImportState(state);
  listings.invalidateListings();
  return { ok: true, stopped: false, remaining: 0, processed };
}

async function runImport(forceFull, logger) {
  const log = logger || noopLogger;
  if (importMutex.locked || zeroPriceReparseRunning) {
    return { ok: true, skipped: true, reason: "import or zero-price reparse already running" };
  }

  return importMutex.run(async () => {
    // Fresh month names each run, so a renamed month folder is picked up.
    monthNameCache.clear();
    // One import at a time across all app processes (the host may run
    // several); the others answer "skipped" instead of scanning twice.
    const locked = await supportDb.withNamedLock("listing-import", () => {
      // also serialize against listings.js/activity.js's writeMutex — both
      // touch the "Data Properti" sheet, and without this a manual listing
      // submission running concurrently with a cron import could each think
      // a given file is new and append it twice
      return writeMutex.run(async () => {
        const start = Date.now();
        const state = loadState();
        let queue = Array.isArray(state.queue) ? state.queue.slice() : [];
        if (forceFull || !queue.length) {
          queue = [ROOT_FOLDER_ID];
        }
        // A full scan is also used for parser migrations. Clear the previous
        // watermark before scanning so existing files are re-parsed instead of
        // being skipped as "unchanged". If the scan hits the time limit, the
        // blank watermark stays in state and the resumed queue keeps doing the
        // same full re-parse until it drains.
        if (forceFull) state.lastImportTime = "";
        if (forceFull && !state.queueMode) state.queueMode = "manual";
        const result = await processQueue(queue, state, start, log);
        result.mode = forceFull ? "full" : "resume";
        return result;
      });
    });
    if (!locked.locked) {
      return { ok: true, skipped: true, reason: "import or zero-price reparse already running in another app process" };
    }
    return locked.value;
  });
}

function startZeroPriceReparse(agentCode, logger) {
  const log = logger || noopLogger;
  if (importMutex.locked || zeroPriceReparseRunning) {
    return { ok: false, started: false, reason: "Import atau reparse lain sedang berjalan." };
  }

  zeroPriceReparseRunning = true;
  const jobId = String(Date.now());
  importMutex.run(() => supportDb.withNamedLock("listing-import", async () => {
    const state = loadState();
    const job = {
      jobId,
      running: true,
      startedAt: new Date().toISOString(),
      completedAt: "",
      total: 0,
      processed: 0,
      recovered: 0,
      stillZero: 0,
      failed: [],
      currentFileName: ""
    };
    state.zeroPriceReparse = job;
    saveReparseState(state);

    try {
      const values = await listings.getPropertyRows();
      const header = values[0] || [];
      const fileIdCol = header.indexOf("file_id");
      const fileNameCol = header.indexOf("file_name");
      const hargaCol = header.indexOf("harga");
      if (fileIdCol < 0 || hargaCol < 0) throw new Error("Kolom file_id atau harga tidak ditemukan.");

      const targets = values.slice(1).map((row) => ({
        fileId: String((row || [])[fileIdCol] || "").trim(),
        fileName: String((row || [])[fileNameCol] || "").trim(),
        harga: Number((row || [])[hargaCol]) || 0
      })).filter((row) => row.fileId && row.harga <= 0);

      job.total = targets.length;
      saveReparseState(state);
      for (const target of targets) {
        job.currentFileName = target.fileName || target.fileId;
        try {
          const result = await listings.reparseListing(agentCode, target.fileId);
          if (Number(result.harga) > 0) job.recovered++;
          else job.stillZero++;
        } catch (error) {
          job.failed.push({ fileName: job.currentFileName, error: error.message || String(error) });
          log.error({ fileId: target.fileId, err: error.message || String(error) }, "zero-price reparse failed");
        }
        job.processed++;
        saveReparseState(state);
      }

      job.running = false;
      job.currentFileName = "";
      job.completedAt = new Date().toISOString();
      saveReparseState(state);
      listings.invalidateListings();
    } catch (error) {
      job.running = false;
      job.currentFileName = "";
      job.completedAt = new Date().toISOString();
      job.error = error.message || String(error);
      saveReparseState(state);
      throw error;
    }
  })).then((locked) => {
    if (locked && locked.locked) return;
    // Another app process is importing or reparsing right now.
    const state = loadState();
    state.zeroPriceReparse = {
      jobId, running: false, startedAt: new Date().toISOString(), completedAt: new Date().toISOString(),
      total: 0, processed: 0, recovered: 0, stillZero: 0, failed: [], currentFileName: "",
      error: "Import atau reparse lain sedang berjalan. Coba lagi setelah selesai."
    };
    saveReparseState(state);
  }).catch((error) => {
    log.error({ err: error.message || String(error) }, "zero-price reparse job failed");
  }).finally(() => {
    zeroPriceReparseRunning = false;
  });

  return { ok: true, started: true, jobId };
}

async function handleCron(logger) {
  const log = logger || noopLogger;
  const now = new Date();
  const p = dates.partsInTz(now);
  const state = loadState();

  // The old importer could leave a large queue behind after its daily scan or
  // five-minute changed-file debounce. Those queues are intentionally not
  // resumed now that imports are manual between the weekly scans.
  if (Array.isArray(state.queue) && state.queue.length) {
    if (state.queueMode !== "weekly" && state.queueMode !== "manual") {
      state.queue = [];
      state.pendingImportAt = 0;
      saveImportState(state);
      return { ok: true, skipped: true, reason: "legacy import queue cleared" };
    }
    return runImport(false, log);
  }

  // One full scan per week, Sunday at 02:00 Asia/Jakarta. The cPanel cron
  // may call this endpoint more than once during the hour; the date guard
  // makes sure only the first call starts the scan.
  if (p.weekday === "Sun" && p.hour === 2) {
    const today = dates.ymd(now);
    // claimRun makes the date guard hold across app processes too.
    if (state.lastFullScanDate !== today && await supportDb.claimRun("weekly-import", today)) {
      state.lastFullScanDate = today;
      state.queue = [ROOT_FOLDER_ID];
      state.queueMode = "weekly";
      saveImportState(state);
      return runImport(true, log);
    }
  }

  return { ok: true, skipped: true, reason: "weekly scan scheduled Sunday 02:00" };
}

function getImportStatus() {
  return loadState();
}

async function auditImport() {
  const startedAt = Date.now();
  const auditMaxMs = 25000;
  const values = await listings.getPropertyRows();
  const propertyIds = new Set(values.slice(1).map((row) => String((row || [])[0] || "").trim()).filter(Boolean));
  const takenDown = await supportDb.takedownIds();
  const discovered = [];
  const seenFolders = new Set();
  const queue = [ROOT_FOLDER_ID];
  let timedOut = false;
  while (queue.length) {
    if (Date.now() - startedAt > auditMaxMs) {
      timedOut = true;
      break;
    }
    const folderId = queue.shift();
    if (!folderId || seenFolders.has(folderId)) continue;
    seenFolders.add(folderId);
    const meta = await drive.getFile(folderId, "id,name,webViewLink");
    const assets = await scanFolderAssets(folderId, meta);
    assets.txtFiles.forEach((file) => discovered.push({ id: file.id, name: file.name, folderId, folderLink: assets.folderUrl }));
    assets.subFolderIds.forEach((id) => queue.push(id));
  }
  const discoveredIds = new Set(discovered.map((file) => file.id));
  const nameCounts = {};
  discovered.forEach((file) => { nameCounts[file.name] = (nameCounts[file.name] || 0) + 1; });
  return {
    generatedAt: new Date().toISOString(),
    auditComplete: !timedOut && queue.length === 0,
    foldersScanned: seenFolders.size,
    sheetRows: Math.max(0, values.length - 1),
    driveNarratives: discovered.length,
    // Taken-down listings are meant to be missing.
    missingInSheet: discovered.filter((file) => !propertyIds.has(file.id) && !takenDown.has(file.id)),
    takenDown: discovered.filter((file) => takenDown.has(file.id)).length,
    // A timed-out audit only has a partial Drive index, so it cannot prove
    // that a Sheet row has no matching Drive file yet.
    missingInDrive: timedOut ? [] : Array.from(propertyIds).filter((id) => !discoveredIds.has(id)),
    duplicateNames: discovered.filter((file) => nameCounts[file.name] > 1),
    zeroOrMissingPrice: values.slice(1).map((row, i) => ({ rowNumber: i + 2, fileId: row[0] || "", fileName: row[1] || "", harga: Number(row[5]) || 0 })).filter((row) => row.harga <= 0)
  };
}

module.exports = { loadState, saveState, runImport, startZeroPriceReparse, handleCron, getImportStatus, auditImport };
