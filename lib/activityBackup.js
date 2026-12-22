"use strict";

const crypto = require("crypto");
const zlib = require("zlib");
const activityDb = require("./activityDb");
const appDb = require("./appDb");
const extraDb = require("./extraDb");
const propertyStore = require("./propertyStore");
const drive = require("./drive");
const dates = require("./dates");

function getBackupFolderId() {
  const id = String(process.env.ACTIVITY_BACKUP_FOLDER_ID || "").trim();
  if (!id) throw new Error("ACTIVITY_BACKUP_FOLDER_ID is not set.");
  return id;
}

function getPublicKey() {
  const encoded = String(process.env.ACTIVITY_BACKUP_PUBLIC_KEY_B64 || "").trim();
  if (!encoded) throw new Error("ACTIVITY_BACKUP_PUBLIC_KEY_B64 is not set.");
  const pem = Buffer.from(encoded, "base64").toString("utf8");
  if (!pem.includes("BEGIN PUBLIC KEY")) throw new Error("Activity backup public key is invalid.");
  return pem;
}

function encryptBackup(payload) {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"), { level: 9 });
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const wrappedKey = crypto.publicEncrypt({
    key: getPublicKey(),
    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: "sha256"
  }, key);
  return Buffer.from(JSON.stringify({
    format: "hepi-encrypted-activity-backup-v1",
    algorithm: "RSA-OAEP-SHA256+A256GCM+gzip",
    wrappedKey: wrappedKey.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64")
  }), "utf8");
}

// v2 holds whichever MySQL data sets are enabled: activity/attendance
// (ACTIVITY_STORAGE), the app tables (APP_DATA_STORAGE), Data Properti
// (LISTING_STORAGE) and Log Harian / Pemilik / Leads ("work"). The restore script also still accepts the older
// activity-only v1 files.
async function buildPayload() {
  const payload = { format: "hepi-backup-v2", createdAt: new Date().toISOString() };
  if (activityDb.enabled()) {
    const activity = await activityDb.exportRows();
    payload.activity = activity.activity;
    payload.attendance = activity.attendance;
  }
  if (appDb.enabled()) {
    payload.app = await appDb.exportRows();
  }
  if (propertyStore.enabled()) {
    payload.listings = await propertyStore.exportRows();
  }
  if (extraDb.enabled()) {
    payload.work = await extraDb.exportRows();
  }
  return payload;
}

async function createDriveBackup() {
  if (!activityDb.enabled() && !appDb.enabled() && !propertyStore.enabled()) {
    throw new Error("Backup requires ACTIVITY_STORAGE, APP_DATA_STORAGE or LISTING_STORAGE set to mysql.");
  }
  const payload = await buildPayload();
  const encrypted = encryptBackup(payload);
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const name = "hepi-data-" + stamp + ".enc.json";
  const file = await drive.uploadFile(getBackupFolderId(), name, "application/json", encrypted);
  const counts = {};
  if (payload.activity) counts.activity = payload.activity.length;
  if (payload.attendance) counts.attendance = payload.attendance.length;
  Object.keys(payload.app || {}).forEach((key) => { counts[key] = payload.app[key].length; });
  if (payload.listings) counts.listings = payload.listings.length;
  Object.keys(payload.work || {}).forEach((key) => { counts[key] = payload.work[key].length; });
  return {
    fileId: file.id,
    fileName: file.name,
    rows: counts,
    bytes: encrypted.length
  };
}

// ---------------------------------------------------------------------------
// Rotation: keep a fixed set of recent backups and move the rest to Drive's
// trash (recoverable for about 30 days). Only files this app made are
// considered (hepi-activity-*.enc.json and hepi-data-*.enc.json); anything
// else in the folder is left alone. The newest backup is always kept.
// ---------------------------------------------------------------------------

const BACKUP_NAME_RE = /^hepi-(?:activity|data)-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.enc\.json$/;
const FOLDER_MIME = "application/vnd.google-apps.folder";
const MAX_TRASH_PER_RUN = 100;

function backupTimeFromName(name) {
  const m = BACKUP_NAME_RE.exec(String(name || ""));
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]);
  return Number.isFinite(ms) ? ms : null;
}

function keepCount(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function retentionPolicy() {
  return {
    enabled: String(process.env.BACKUP_ROTATION || "on").trim().toLowerCase() !== "off",
    daily: keepCount("BACKUP_KEEP_DAILY", 7),
    weekly: keepCount("BACKUP_KEEP_WEEKLY", 8),
    monthly: keepCount("BACKUP_KEEP_MONTHLY", 12)
  };
}

function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

// ISO 8601 week (Monday start), from a calendar date in WIB.
function isoWeekKey(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  const weekday = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
  return d.getUTCFullYear() + "-W" + pad2(week);
}

function bucketKeys(ms) {
  const p = dates.partsInTz(new Date(ms));
  return {
    day: p.year + "-" + pad2(p.month) + "-" + pad2(p.day),
    week: isoWeekKey(p.year, p.month, p.day),
    month: p.year + "-" + pad2(p.month)
  };
}

// Same rule as restic's --keep-daily/--keep-weekly/--keep-monthly: walking
// from newest to oldest, keep the newest backup of each of the last N days,
// weeks and months that have a backup. A file kept by any rule stays.
function selectBackupsToKeep(backups, policy) {
  const sorted = backups.slice().sort((a, b) => b.time - a.time);
  const keep = new Set();
  if (sorted.length) keep.add(sorted[0].id);
  [["day", policy.daily], ["week", policy.weekly], ["month", policy.monthly]].forEach(([unit, count]) => {
    let lastKey = null;
    let kept = 0;
    for (const backup of sorted) {
      if (kept >= count) break;
      const key = backup.keys[unit];
      if (key === lastKey) continue;
      lastKey = key;
      kept++;
      keep.add(backup.id);
    }
  });
  return keep;
}

async function pruneOldBackups(newBackupId) {
  const policy = retentionPolicy();
  if (!policy.enabled) return { skipped: "BACKUP_ROTATION=off" };

  const files = await drive.listChildren(getBackupFolderId());
  const backups = files
    .filter((f) => f.mimeType !== FOLDER_MIME)
    .map((f) => ({ id: f.id, name: f.name, time: backupTimeFromName(f.name) }))
    .filter((f) => f.time != null)
    .map((f) => Object.assign(f, { keys: bucketKeys(f.time) }));

  // If the backup just written is not in the listing, the listing cannot be
  // trusted to be complete; skip this run instead of trashing anything.
  if (newBackupId && !backups.some((b) => b.id === newBackupId)) {
    return { skipped: "new backup not visible in folder listing yet" };
  }

  const keep = selectBackupsToKeep(backups, policy);
  const toTrash = backups
    .filter((b) => !keep.has(b.id))
    .sort((a, b) => a.time - b.time)
    .slice(0, MAX_TRASH_PER_RUN);

  const trashed = [];
  const failed = [];
  for (const backup of toTrash) {
    try {
      await drive.trashFile(backup.id);
      trashed.push(backup.name);
    } catch (err) {
      failed.push({ name: backup.name, error: err && err.message ? err.message : String(err) });
    }
  }
  return {
    policy: { daily: policy.daily, weekly: policy.weekly, monthly: policy.monthly },
    found: backups.length,
    kept: keep.size,
    trashed,
    failed
  };
}

module.exports = { buildPayload, createDriveBackup, pruneOldBackups, selectBackupsToKeep, backupTimeFromName, bucketKeys };
