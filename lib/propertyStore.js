"use strict";

// Where the Data Properti rows live. LISTING_STORAGE=mysql keeps them in the
// hepi_listings table, and listingMirror.js rewrites the Data Properti sheet
// from it as a backup copy. Otherwise the sheet itself is the store.
//
// Either way a row is the sheet's cells in PROPERTY_HEADERS order (numbers
// stay numbers, trailing empty cells are dropped like the Sheets API does),
// and readRows() returns the header row first, so callers work the same with
// both storages. Row numbers are sheet row numbers in Sheets mode; in MySQL
// mode callers pass them back unchanged and rows are found by file ID.

const db = require("./db");
const sheets = require("./sheets");
const { SHEET_NAMES, PROPERTY_HEADERS } = require("./config");

const TABLE = "hepi_listings";
const WIDTH = PROPERTY_HEADERS.length;
const FILE_ID_RE = /^[\x21-\x7e]{1,128}$/;

let changeListener = null;

function enabled() {
  return String(process.env.LISTING_STORAGE || "sheets").trim().toLowerCase() === "mysql";
}

// listingMirror registers here, so every MySQL write schedules a sheet copy.
function onChange(fn) {
  changeListener = fn;
}

function changed() {
  if (!changeListener) return;
  try {
    changeListener();
  } catch (e) {
    // the backup copy never fails a write
  }
}

function fullRow(row) {
  const out = Array.isArray(row) ? row.slice(0, WIDTH) : [];
  while (out.length < WIDTH) out.push("");
  return out.map((value) => (value === null || value === undefined ? "" : value));
}

function trimRow(row) {
  const out = fullRow(row);
  while (out.length && out[out.length - 1] === "") out.pop();
  return out;
}

function parseCells(text) {
  try {
    const cells = JSON.parse(String(text || "[]"));
    return Array.isArray(cells) ? cells : [];
  } catch (e) {
    return [];
  }
}

function fileIdOf(row) {
  return String((row || [])[0] == null ? "" : row[0]).trim();
}

function requireFileId(fileId) {
  const id = String(fileId || "").trim();
  if (!FILE_ID_RE.test(id)) throw new Error("File ID listing tidak valid.");
  return id;
}

function pool() {
  return db.getPool();
}

async function checkSchema() {
  await pool().query("SELECT file_id, row_order, cells, updated_at FROM " + TABLE + " LIMIT 0");
}

// ---- reads ----

async function readRows() {
  if (!enabled()) {
    await sheets.ensurePropertySheet();
    return sheets.getValues(SHEET_NAMES.PROPERTIES, "A1:AB");
  }
  const [rows] = await pool().query("SELECT cells FROM " + TABLE + " ORDER BY row_order, file_id");
  return [PROPERTY_HEADERS.slice()].concat(rows.map((row) => trimRow(parseCells(row.cells))));
}

// First row with this file ID: { rowNumber, header, row } or null.
async function findRow(fileId) {
  const id = String(fileId || "").trim();
  if (!id) return null;
  if (!enabled()) {
    const values = await readRows();
    if (values.length < 2) return null;
    const header = values[0];
    const fileIdCol = header.indexOf("file_id");
    for (let i = 1; i < values.length; i++) {
      if (String((values[i] || [])[fileIdCol]) === id) {
        return { rowNumber: i + 1, header, row: values[i] || [] };
      }
    }
    return null;
  }
  const [rows] = await pool().query("SELECT row_order, cells FROM " + TABLE + " WHERE file_id = ? LIMIT 1", [id]);
  if (!rows.length) return null;
  return { rowNumber: Number(rows[0].row_order), header: PROPERTY_HEADERS.slice(), row: trimRow(parseCells(rows[0].cells)) };
}

// Changes whenever a listing is added, changed or deleted: the row count and
// the newest change time. Lets a cached copy of the table be checked with
// one small query (MySQL mode only).
async function fingerprint() {
  const [rows] = await pool().query(
    "SELECT COUNT(*) AS row_count, MAX(updated_at) AS last_change FROM " + TABLE
  );
  return String(rows[0].row_count) + "|" + String(rows[0].last_change || "");
}

// ---- writes ----

async function upsertDbRow(row) {
  const id = requireFileId(fileIdOf(row));
  await pool().query(
    "INSERT INTO " + TABLE + " (file_id, row_order, cells, updated_at) "
      + "SELECT ?, COALESCE(MAX(row_order), 0) + 1, ?, ? FROM " + TABLE + " "
      + "ON DUPLICATE KEY UPDATE cells = VALUES(cells), updated_at = VALUES(updated_at)",
    [id, JSON.stringify(trimRow(row)), db.nowDb()]
  );
}

// Adds a row at the end. Returns its row number (in MySQL mode: its position
// in the given values array, so the caller's in-memory copy stays in step).
async function appendRow(row, values) {
  if (!enabled()) return sheets.appendValues(SHEET_NAMES.PROPERTIES, [row]);
  await upsertDbRow(row);
  changed();
  return Array.isArray(values) ? values.length + 1 : 0;
}

// Replaces a whole row (the file ID is the row's first cell).
async function writeRow(rowNumber, row) {
  if (!enabled()) {
    return sheets.updateValues(SHEET_NAMES.PROPERTIES, "A" + rowNumber + ":AB" + rowNumber, [row]);
  }
  await upsertDbRow(row);
  changed();
}

async function writeDbCells(connection, fileId, colIndex, cells) {
  const id = requireFileId(fileId);
  const [rows] = await connection.query("SELECT cells FROM " + TABLE + " WHERE file_id = ? FOR UPDATE", [id]);
  if (!rows.length) throw new Error("Listing tidak ditemukan.");
  const row = fullRow(parseCells(rows[0].cells));
  cells.forEach((value, offset) => {
    if (colIndex + offset < WIDTH) row[colIndex + offset] = value === null || value === undefined ? "" : value;
  });
  await connection.query(
    "UPDATE " + TABLE + " SET cells = ?, updated_at = ? WHERE file_id = ?",
    [JSON.stringify(trimRow(row)), db.nowDb(), id]
  );
}

// Changes one row starting from what is stored right now (inside a row lock
// in MySQL), so values another app process wrote meanwhile, such as SOLD,
// HOT or a revision, are kept. fn(currentRow) returns the new row. Nothing
// is written when the row did not change. Returns the row as stored.
// Sheets mode has no lock and starts from the caller's copy in `values`.
async function updateRowWith(rowNumber, fileId, fn, values) {
  if (!enabled()) {
    const current = fullRow((values && values[rowNumber - 1]) || []);
    const next = fullRow(fn(current.slice()));
    if (JSON.stringify(trimRow(next)) !== JSON.stringify(trimRow(current))) {
      await sheets.updateValues(SHEET_NAMES.PROPERTIES, "A" + rowNumber + ":AB" + rowNumber, [next]);
    }
    return next;
  }
  const id = requireFileId(fileId);
  let wrote = false;
  const next = await db.withTransaction(async (connection) => {
    const [rows] = await connection.query("SELECT cells FROM " + TABLE + " WHERE file_id = ? FOR UPDATE", [id]);
    if (!rows.length) throw new Error("Listing tidak ditemukan.");
    const current = fullRow(parseCells(rows[0].cells));
    const updated = fullRow(fn(current.slice()));
    const text = JSON.stringify(trimRow(updated));
    if (text !== JSON.stringify(trimRow(current))) {
      await connection.query("UPDATE " + TABLE + " SET cells = ?, updated_at = ? WHERE file_id = ?", [text, db.nowDb(), id]);
      wrote = true;
    }
    return updated;
  });
  if (wrote) changed();
  return next;
}

// Writes cells side by side in one row, starting at colIndex (0-based).
async function writeCells(rowNumber, fileId, colIndex, cells) {
  if (!enabled()) {
    const range = sheets.colLetter(colIndex) + rowNumber + ":" + sheets.colLetter(colIndex + cells.length - 1) + rowNumber;
    return sheets.updateValues(SHEET_NAMES.PROPERTIES, range, [cells]);
  }
  await db.withTransaction((connection) => writeDbCells(connection, fileId, colIndex, cells));
  changed();
}

// updates: [{ rowNumber, fileId, colIndex, cells }]
async function writeCellsBatch(updates) {
  const list = Array.isArray(updates) ? updates : [];
  if (!list.length) return;
  if (!enabled()) {
    const data = list.map((u) => ({
      range: sheets.a1(SHEET_NAMES.PROPERTIES,
        sheets.colLetter(u.colIndex) + u.rowNumber + ":" + sheets.colLetter(u.colIndex + u.cells.length - 1) + u.rowNumber),
      values: [u.cells]
    }));
    for (let i = 0; i < data.length; i += 500) await sheets.batchUpdateValues(data.slice(i, i + 500));
    return;
  }
  await db.withTransaction(async (connection) => {
    for (const u of list) await writeDbCells(connection, u.fileId, u.colIndex, u.cells);
  });
  changed();
}

async function deleteRow(rowNumber, fileId) {
  if (!enabled()) return sheets.deleteRow(SHEET_NAMES.PROPERTIES, rowNumber);
  await pool().query("DELETE FROM " + TABLE + " WHERE file_id = ?", [requireFileId(fileId)]);
  changed();
}

// ---- import / backup ----

async function exportRows() {
  const [rows] = await pool().query(
    "SELECT file_id, row_order, cells, updated_at FROM " + TABLE + " ORDER BY row_order, file_id"
  );
  return rows.map((row) => ({
    file_id: row.file_id,
    row_order: Number(row.row_order),
    cells: String(row.cells),
    updated_at: row.updated_at == null ? null : String(row.updated_at)
  }));
}

// Into an empty table only, in one transaction, so a repeated run can never
// duplicate or overwrite rows. onProgress(done, total) is called after each
// batch of 100 rows (nothing is saved until the whole import succeeds).
async function importRows(rows, onProgress) {
  const list = Array.isArray(rows) ? rows : [];
  return db.withTransaction(async (connection) => {
    const [countRows] = await connection.query("SELECT COUNT(*) AS row_count FROM " + TABLE);
    if (Number(countRows[0].row_count)) {
      throw new Error("Import stopped: table " + TABLE + " is not empty. Existing data was left unchanged.");
    }
    const now = db.nowDb();
    for (let offset = 0; offset < list.length; offset += 100) {
      const chunk = list.slice(offset, offset + 100);
      const values = [];
      chunk.forEach((row) => {
        values.push(requireFileId(row.file_id), Number(row.row_order), String(row.cells), row.updated_at || now);
      });
      await connection.query(
        "INSERT INTO " + TABLE + " (file_id, row_order, cells, updated_at) VALUES "
          + chunk.map(() => "(?, ?, ?, ?)").join(", "),
        values
      );
      if (typeof onProgress === "function") onProgress(offset + chunk.length, list.length);
    }
    const [after] = await connection.query("SELECT COUNT(*) AS row_count FROM " + TABLE);
    const count = Number(after[0].row_count);
    if (count !== list.length) throw new Error("Import row count for " + TABLE + " does not match the source.");
    return count;
  });
}

module.exports = {
  TABLE,
  WIDTH,
  enabled,
  onChange,
  checkSchema,
  readRows,
  findRow,
  fingerprint,
  appendRow,
  writeRow,
  writeCells,
  writeCellsBatch,
  updateRowWith,
  deleteRow,
  exportRows,
  importRows,
  fullRow,
  trimRow,
  parseCells,
  FILE_ID_RE
};
