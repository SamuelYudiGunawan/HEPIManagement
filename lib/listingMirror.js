"use strict";

// With LISTING_STORAGE=mysql, keeps the Data Properti sheet as a backup copy
// of the hepi_listings table. Every listing change schedules a copy a minute
// later (so several SOLD/HOT taps share one), and the 10-minute cron calls
// syncIfChanged() as well, so a copy missed by an app restart is caught up.
// The website never reads the sheet in this mode, so a late or failed copy
// cannot affect it. Switching back to LISTING_STORAGE=sheets uses this copy
// as the live data again.
//
// To spare the server and the Google quota:
// - a run whose table fingerprint (row count + newest change) is the same as
//   at the last copy does nothing (checked in full every few hours anyway);
// - when only some rows changed and the row count is the same, only those
//   rows are written; the whole sheet is still rewritten once a day.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const sheets = require("./sheets");
const store = require("./propertyStore");
const config = require("./config");
const db = require("./db");

const DELAY_MS = 60000;
const CHUNK_ROWS = 1000;
// Trust an unchanged fingerprint only when the newest change is older than
// this (a write still being saved could otherwise slip past it), and never
// for longer than FULL_CHECK_MS.
const QUIET_MS = 10000;
const FULL_CHECK_MS = 6 * 3600 * 1000;
// Write changed rows one by one up to this many; more, or a day since the
// last full copy (which also undoes edits made by hand in the sheet), and
// the whole sheet is rewritten.
const PATCH_MAX_ROWS = 200;
const FULL_COPY_MS = 24 * 3600 * 1000;
// The sheet is the backup of the table: when the table suddenly holds less
// than half of the listings the last copy had (an emptied table, a bad
// restore), the copy stops instead of overwriting the good backup. Listings
// taken down one by one never come near this. To accept such a drop on
// purpose, set LISTING_SHEET_BACKUP_ALLOW_DROP=true for one run.
const DROP_GUARD_MIN_ROWS = 50;
const DROP_GUARD_RATIO = 0.5;

let timer = null;
let running = null;
let rerun = false;

function stateFile() {
  return path.join(config.DATA_DIR, "listing-sheet-backup.json");
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), "utf8")) || {};
  } catch (e) {
    return {};
  }
}

function saveState(state) {
  try {
    if (!fs.existsSync(config.DATA_DIR)) fs.mkdirSync(config.DATA_DIR, { recursive: true });
    const tmp = stateFile() + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, stateFile());
  } catch (e) {
    // Without the state file the next run simply rewrites the sheet again.
  }
}

function errorText(err) {
  return err && err.message ? err.message : String(err);
}

function rowHash(row) {
  return crypto.createHash("sha1").update(JSON.stringify(row)).digest("hex").slice(0, 16);
}

// "count|2026-12-22 03:04:05.678" -> ms of the newest change (0 if none).
function lastChangeMs(fingerprint) {
  const text = String(fingerprint || "");
  const at = text.slice(text.indexOf("|") + 1);
  return Date.parse(db.fromDbDateTime(at)) || 0;
}

async function copyToSheet() {
  const state = loadState();
  const now = Date.now();
  // Read before the rows, so a change made while copying shows up as a new
  // fingerprint next time.
  const fingerprint = await store.fingerprint();
  const quiet = now - lastChangeMs(fingerprint) > QUIET_MS;
  const checkedAt = Date.parse(state.checkedAt || "") || 0;
  if (fingerprint && state.fingerprint === fingerprint && quiet && now - checkedAt < FULL_CHECK_MS) {
    return { ok: true, changed: false, rows: Number(state.rows) || 0 };
  }
  const checked = { fingerprint: quiet ? fingerprint : "", checkedAt: new Date(now).toISOString() };

  const values = await store.readRows();
  // Full-width rows, so a cell emptied in MySQL is emptied in the sheet too.
  const rows = values.map((row, i) => (i === 0 ? row.slice() : store.fullRow(row)));
  const hash = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  const rowHashes = rows.map(rowHash);
  if (state.hash === hash) {
    saveState(Object.assign({}, state, checked, { rowHashes }));
    return { ok: true, changed: false, rows: rows.length - 1 };
  }
  const previousRows = Number(state.rows) || 0;
  const allowDrop = String(process.env.LISTING_SHEET_BACKUP_ALLOW_DROP || "").trim().toLowerCase() === "true";
  if (!allowDrop && previousRows >= DROP_GUARD_MIN_ROWS && rows.length - 1 < previousRows * DROP_GUARD_RATIO) {
    const err = new Error("Backup Data Properti dihentikan: tabel listing tinggal " + (rows.length - 1)
      + " baris, backup terakhir " + previousRows + " baris.");
    err.code = "LISTING_BACKUP_DROP";
    throw err;
  }

  await sheets.ensurePropertySheet();
  const sheetName = config.SHEET_NAMES.PROPERTIES;
  const at = new Date().toISOString();
  const fullAt = Date.parse(state.fullAt || "") || 0;
  const old = Array.isArray(state.rowHashes) ? state.rowHashes : null;
  if (old && old.length === rowHashes.length && now - fullAt < FULL_COPY_MS) {
    const changedRows = [];
    rowHashes.forEach((h, i) => { if (h !== old[i]) changedRows.push(i); });
    if (changedRows.length && changedRows.length <= PATCH_MAX_ROWS) {
      await sheets.batchUpdateValues(changedRows.map((i) => ({
        range: sheets.a1(sheetName, "A" + (i + 1) + ":AB" + (i + 1)),
        values: [rows[i]]
      })));
      saveState(Object.assign({}, checked, { hash, rows: rows.length - 1, at, fullAt: state.fullAt, rowHashes }));
      return { ok: true, changed: true, rows: rows.length - 1, patched: changedRows.length };
    }
  }

  for (let start = 0; start < rows.length; start += CHUNK_ROWS) {
    const chunk = rows.slice(start, start + CHUNK_ROWS);
    await sheets.updateValues(sheetName, "A" + (start + 1) + ":AB" + (start + chunk.length), chunk);
  }
  // Rows of listings that were deleted since the last copy.
  await sheets.clearValues(sheetName, "A" + (rows.length + 1) + ":AB");
  saveState(Object.assign({}, checked, { hash, rows: rows.length - 1, at, fullAt: at, rowHashes }));
  return { ok: true, changed: true, rows: rows.length - 1 };
}

// Copies the table to the sheet when it changed since the last copy.
async function syncIfChanged(log) {
  if (!store.enabled()) return { skipped: true, reason: "listing_storage_sheets" };
  if (running) {
    rerun = true;
    return running;
  }
  running = (async () => {
    let result;
    let changed = false;
    do {
      rerun = false;
      result = await copyToSheet();
      changed = changed || result.changed;
    } while (rerun);
    return Object.assign({}, result, { changed });
  })().then((result) => result, (err) => {
    if (log) log.error({ err: errorText(err) }, "Data Properti sheet backup failed");
    else console.error("Data Properti sheet backup failed: " + errorText(err));
    return { ok: false, error: err && err.code === "LISTING_BACKUP_DROP" ? err.message : "Data Properti sheet backup failed" };
  }).finally(() => {
    running = null;
  });
  return running;
}

function schedule() {
  if (!store.enabled() || timer) return;
  timer = setTimeout(() => {
    timer = null;
    syncIfChanged();
  }, DELAY_MS);
  if (typeof timer.unref === "function") timer.unref();
}

store.onChange(schedule);

module.exports = { syncIfChanged, schedule, DELAY_MS };
