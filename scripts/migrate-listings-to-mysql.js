"use strict";

// Copies the Data Properti sheet into the hepi_listings MySQL table, for the
// move to LISTING_STORAGE=mysql. Without --import it only checks the sheet and
// prints a summary. Google Sheets is never modified; the sheet stays as the
// backup copy that the website keeps rewriting from MySQL afterwards.
//
// Rows keep their sheet order. A file ID that appears on more than one row
// becomes one row: the last one, keeping SOLD/HOT if any copy had it and the
// newest last_updated. Rows without a usable file ID are left out. Both are
// listed as warnings so they can be checked first.

try { require("dotenv").config(); } catch (e) {}

const sheets = require("../lib/sheets");
const db = require("../lib/db");
const store = require("../lib/propertyStore");
const dates = require("../lib/dates");
const { SHEET_NAMES, PROPERTY_HEADERS } = require("../lib/config");

const doImport = process.argv.includes("--import");
const showHelp = process.argv.includes("--help");

const COL = {};
PROPERTY_HEADERS.forEach((name, index) => { COL[name] = index; });

function text(value) {
  return value == null ? "" : String(value).trim();
}

function blankRow(row) {
  return !row || !row.some((value) => text(value));
}

function isYes(value) {
  return text(value).toUpperCase() === "YA";
}

function timeMs(value) {
  return text(value) ? dates.dateCreatedMs(value) || 0 : 0;
}

// Earlier duplicate rows only add flags the kept row is missing.
function mergeInto(kept, older) {
  if (!isYes(kept[COL.sold]) && isYes(older[COL.sold])) kept[COL.sold] = older[COL.sold];
  if (!isYes(kept[COL.hot]) && isYes(older[COL.hot])) {
    kept[COL.hot] = older[COL.hot];
    if (!text(kept[COL.tanggal_ditandai_hot])) kept[COL.tanggal_ditandai_hot] = older[COL.tanggal_ditandai_hot];
  }
  if (timeMs(older[COL.last_updated]) > timeMs(kept[COL.last_updated])) {
    kept[COL.last_updated] = older[COL.last_updated];
  }
}

function buildRows(values) {
  const warnings = [];
  const header = (values[0] || []).map(text);
  const mismatch = PROPERTY_HEADERS.findIndex((name, i) => header[i] !== name);
  if (mismatch !== -1) {
    throw new Error("Data Properti header does not match the app columns (column " + sheets.colLetter(mismatch)
      + ": expected \"" + PROPERTY_HEADERS[mismatch] + "\", found \"" + (header[mismatch] || "") + "\").");
  }

  const byId = new Map();
  let blank = 0;
  values.slice(1).forEach((raw, offset) => {
    const rowNumber = offset + 2;
    if (blankRow(raw)) {
      blank++;
      return;
    }
    const row = store.fullRow(raw);
    const fileId = text(row[COL.file_id]);
    if (!store.FILE_ID_RE.test(fileId)) {
      warnings.push("row " + rowNumber + ": " + (fileId ? "file ID is not valid" : "no file ID")
        + "; left out (" + (text(row[COL.file_name]) || "no name") + ").");
      return;
    }
    row[COL.file_id] = fileId;
    const earlier = byId.get(fileId);
    if (earlier) {
      warnings.push("row " + rowNumber + ": same file ID as row " + earlier.rowNumber.join(", ")
        + "; only row " + rowNumber + " is kept (" + (text(row[COL.file_name]) || fileId) + ").");
      mergeInto(row, earlier.row);
      byId.delete(fileId);
      byId.set(fileId, { row, rowNumber: earlier.rowNumber.concat(rowNumber), order: rowNumber });
      return;
    }
    byId.set(fileId, { row, rowNumber: [rowNumber], order: rowNumber });
  });

  const now = db.nowDb();
  const rows = Array.from(byId.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .map(([fileId, entry]) => ({
      file_id: fileId,
      row_order: entry.order,
      cells: JSON.stringify(store.trimRow(entry.row)),
      updated_at: now
    }));
  return { rows, warnings, blank, sheetRows: values.length - 1 };
}

async function main() {
  if (showHelp) {
    console.log("Usage: node scripts/migrate-listings-to-mysql.js [--import]");
    console.log("Without --import, checks the Data Properti sheet and prints a dry-run summary.");
    return;
  }
  if (!process.env.GOOGLE_SHEETS_ID) throw new Error("GOOGLE_SHEETS_ID is not set.");
  if (!process.env.MYSQL_HOST || !process.env.MYSQL_USER || !process.env.MYSQL_DATABASE || !process.env.MYSQL_PASSWORD) {
    throw new Error("Set MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, and MYSQL_DATABASE before running migration.");
  }

  const started = Date.now();
  const elapsed = () => ((Date.now() - started) / 1000).toFixed(1) + "s";
  const steps = doImport ? 4 : 3;

  console.log("[1/" + steps + "] Reading the Data Properti sheet...");
  const values = await sheets.getValues(SHEET_NAMES.PROPERTIES, "A1:AB");
  if (!values.length) throw new Error("Data Properti sheet is empty.");
  console.log("      " + Math.max(0, values.length - 1) + " row(s) read (" + elapsed() + ")");

  console.log("[2/" + steps + "] Checking rows...");
  const source = buildRows(values);
  console.log("      Data Properti sheet: " + source.sheetRows + " row(s) below the header"
    + (source.blank ? ", " + source.blank + " blank" : ""));
  console.log("      Listings to import: " + source.rows.length);
  if (source.warnings.length) {
    console.log("      Warnings (" + source.warnings.length + "):");
    source.warnings.slice(0, 80).forEach((w) => console.log("      - " + w));
    if (source.warnings.length > 80) console.log("      - Additional warnings omitted.");
  } else {
    console.log("      No warnings.");
  }

  console.log("[3/" + steps + "] Checking MySQL table " + store.TABLE + "...");
  await store.checkSchema();
  const [countRows] = await db.getPool().query("SELECT COUNT(*) AS row_count FROM " + store.TABLE);
  const existing = Number(countRows[0].row_count);
  console.log("      Table found, " + existing + " row(s) in it" + (existing ? " (--import only fills an empty table)" : "") + ".");
  if (!doImport) {
    console.log("Dry run only; no database rows were written (" + elapsed() + "). Use --import after reviewing this report.");
    return;
  }
  if (existing) throw new Error("Import stopped: table " + store.TABLE + " is not empty. Existing data was left unchanged.");

  console.log("[4/" + steps + "] Importing " + source.rows.length + " listing(s) in one transaction...");
  const count = await store.importRows(source.rows, (done, total) => {
    if (done % 500 === 0 || done === total) console.log("      " + done + "/" + total + " written (" + elapsed() + ")");
  });
  console.log("Imported and saved " + count + " listing(s) into " + store.TABLE + " (" + elapsed() + ").");
  console.log("Google Sheets was left unchanged. Set LISTING_STORAGE=mysql and restart the app to use MySQL.");
}

if (require.main === module) {
  process.env.LISTING_STORAGE = "mysql";
  main().catch((error) => {
    console.error(error && error.message ? error.message : "Migration failed.");
    process.exitCode = 1;
  }).finally(() => db.closePool().catch(() => {}));
}

module.exports = { buildRows, main };
