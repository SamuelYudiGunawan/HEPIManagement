"use strict";

try { require("dotenv").config(); } catch (e) {}

const fs = require("fs");

const inputPath = process.argv[2];
const doRestore = process.argv.includes("--restore");

// Supports the activity-only v1 files and the v2 files that can also hold
// the app tables (agents, form listings, revisions, push subscriptions),
// Data Properti (hepi_listings) and Log Harian / Pemilik / Leads ("work").
function readBackup(path) {
  const backup = JSON.parse(fs.readFileSync(path, "utf8"));
  if (backup.format === "hepi-activity-backup-v1") {
    if (!Array.isArray(backup.activity) || !Array.isArray(backup.attendance)) {
      throw new Error("Incomplete activity backup file.");
    }
    return { createdAt: backup.createdAt, activity: backup.activity, attendance: backup.attendance, app: null, listings: null, work: null };
  }
  if (backup.format === "hepi-backup-v2") {
    const hasActivity = Array.isArray(backup.activity) && Array.isArray(backup.attendance);
    const app = backup.app && typeof backup.app === "object" ? backup.app : null;
    const listings = Array.isArray(backup.listings) ? backup.listings : null;
    const work = backup.work && typeof backup.work === "object" ? backup.work : null;
    if (!hasActivity && !app && !listings && !work) throw new Error("Backup file has no data sections.");
    return {
      createdAt: backup.createdAt,
      activity: hasActivity ? backup.activity : null,
      attendance: hasActivity ? backup.attendance : null,
      app,
      listings,
      work
    };
  }
  throw new Error("Unsupported backup file format.");
}

async function main() {
  if (!inputPath || inputPath === "--help") {
    console.log("Usage: node scripts/restore-activity-backup.js decrypted-backup.json [--restore]");
    console.log("Without --restore, validates the file and prints a dry-run summary.");
    return;
  }
  if (!process.env.MYSQL_HOST || !process.env.MYSQL_USER || !process.env.MYSQL_DATABASE || !process.env.MYSQL_PASSWORD) {
    throw new Error("Set MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, and MYSQL_DATABASE before restoring.");
  }
  const backup = readBackup(inputPath);
  console.log("Backup created: " + String(backup.createdAt || "unknown"));
  if (backup.activity) {
    console.log("Daily Activity rows: " + backup.activity.length);
    console.log("Absensi Meeting rows: " + backup.attendance.length);
  }
  if (backup.app) {
    Object.keys(backup.app).forEach((key) => {
      if (Array.isArray(backup.app[key])) console.log("App table " + key + ": " + backup.app[key].length + " row(s)");
    });
  }
  if (backup.listings) console.log("Data Properti (hepi_listings): " + backup.listings.length + " row(s)");
  if (backup.work) {
    Object.keys(backup.work).forEach((key) => {
      if (Array.isArray(backup.work[key])) console.log("Log Harian / Pemilik / Leads table " + key + ": " + backup.work[key].length + " row(s)");
    });
  }
  if (!doRestore) {
    console.log("Dry run only; no database rows were written. Use --restore after reviewing this report.");
    return;
  }

  // Each restore writes only into empty tables and checks row counts.
  if (backup.activity) {
    process.env.ACTIVITY_STORAGE = "mysql";
    const activityDb = require("../lib/activityDb");
    const result = await activityDb.importRows(backup.activity, backup.attendance);
    console.log("Restored rows: Daily Activity=" + result.activity + ", Absensi Meeting=" + result.attendance);
  }
  if (backup.app) {
    process.env.APP_DATA_STORAGE = "mysql";
    const appDb = require("../lib/appDb");
    const counts = await appDb.importRows(backup.app);
    console.log("Restored app rows: " + Object.keys(counts).map((key) => key + "=" + counts[key]).join(", "));
  }
  if (backup.listings) {
    const propertyStore = require("../lib/propertyStore");
    const count = await propertyStore.importRows(backup.listings);
    console.log("Restored Data Properti rows: " + count);
  }
  if (backup.work) {
    const extraDb = require("../lib/extraDb");
    const counts = await extraDb.importRows(backup.work);
    console.log("Restored Log Harian / Pemilik / Leads rows: " + Object.keys(counts).map((key) => key + "=" + counts[key]).join(", "));
  }
}

main().catch((error) => {
  console.error(error && error.message ? error.message : "Restore failed.");
  process.exitCode = 1;
}).finally(() => require("../lib/db").closePool().catch(() => {}));
