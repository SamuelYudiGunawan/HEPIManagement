"use strict";

// Small support tables the app creates for itself when MySQL is in use:
//
//   hepi_listing_takedowns  listings taken down by the office, so the Drive
//                           import never adds them back
//   hepi_job_runs           "this daily job already ran today" claims, shared
//                           by every app process, and "leave this job alone
//                           until" for one that was told to wait
//   hepi_request_keys       one answer per client request ID, so a phone
//                           that retries after a timeout does not save twice
//
// The tables are created at startup when missing (see ensureSchema). If that
// is not possible (no MySQL, or the database user may not create tables),
// everything here still works for the current process: takedowns are kept in
// a file in DATA_DIR, the rest in memory.

const fs = require("fs");
const path = require("path");
const db = require("./db");
const config = require("./config");

const TAKEDOWNS = "hepi_listing_takedowns";
const JOB_RUNS = "hepi_job_runs";
const REQUEST_KEYS = "hepi_request_keys";

let available = false;

function mysqlInUse() {
  return ["LISTING_STORAGE", "APP_DATA_STORAGE", "ACTIVITY_STORAGE"]
    .some((name) => String(process.env[name] || "").trim().toLowerCase() === "mysql");
}

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS " + TAKEDOWNS + " ("
    + " file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
    + " file_name VARCHAR(512) NOT NULL DEFAULT '',"
    + " taken_down_by VARCHAR(32) NOT NULL DEFAULT '',"
    + " taken_down_at DATETIME(3) NOT NULL,"
    + " PRIMARY KEY (file_id)"
    + ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "CREATE TABLE IF NOT EXISTS " + JOB_RUNS + " ("
    + " job VARCHAR(64) CHARACTER SET ascii NOT NULL,"
    + " run_key VARCHAR(64) CHARACTER SET ascii NOT NULL,"
    + " claimed_at DATETIME(3) NOT NULL,"
    + " PRIMARY KEY (job, run_key),"
    + " KEY ix_hepi_job_runs_claimed (claimed_at)"
    + ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "CREATE TABLE IF NOT EXISTS " + REQUEST_KEYS + " ("
    + " request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
    + " agent_code VARCHAR(32) NOT NULL DEFAULT '',"
    + " status VARCHAR(16) CHARACTER SET ascii NOT NULL,"
    + " result MEDIUMTEXT NULL,"
    + " created_at DATETIME(3) NOT NULL,"
    + " PRIMARY KEY (request_key),"
    + " KEY ix_hepi_request_keys_created (created_at)"
    + ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
];

// Creates the support tables when missing and adds the listing change-check
// index. Never throws: on failure the app runs with the fallbacks above.
async function ensureSchema(log) {
  if (!mysqlInUse()) return { ok: false, reason: "mysql not in use" };
  const warn = (msg, err) => { if (log && log.warn) log.warn({ err: err && err.message }, msg); };
  try {
    for (const sql of SCHEMA) await db.getPool().query(sql);
    available = true;
  } catch (err) {
    available = false;
    warn("Support tables could not be created; using per-process fallbacks.", err);
  }
  if (String(process.env.LISTING_STORAGE || "").trim().toLowerCase() === "mysql") {
    await ensureIndex("hepi_listings", "ix_hepi_listings_updated", "(updated_at)").catch((err) => {
      warn("Index ix_hepi_listings_updated could not be added.", err);
    });
  }
  return { ok: available };
}

async function ensureIndex(table, name, columns) {
  const [rows] = await db.getPool().query(
    "SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1",
    [table, name]
  );
  if (rows.length) return false;
  try {
    await db.getPool().query("ALTER TABLE " + table + " ADD KEY " + name + " " + columns);
  } catch (err) {
    // Another app process starting at the same moment may have added it.
    if (err && err.code === "ER_DUP_KEYNAME") return false;
    throw err;
  }
  return true;
}

// ---- takedowns ----

function takedownFile() {
  return path.join(config.DATA_DIR, "listing-takedowns.json");
}

function readTakedownFile() {
  try {
    const data = JSON.parse(fs.readFileSync(takedownFile(), "utf8"));
    return data && typeof data === "object" ? data : {};
  } catch (e) {
    return {};
  }
}

function writeTakedownFile(data) {
  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  const tmp = takedownFile() + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, takedownFile());
}

async function addTakedown(fileId, fileName, agentCode) {
  const id = String(fileId || "").trim();
  if (!id) return;
  if (available) {
    await db.getPool().query(
      "INSERT INTO " + TAKEDOWNS + " (file_id, file_name, taken_down_by, taken_down_at) VALUES (?, ?, ?, ?) "
        + "ON DUPLICATE KEY UPDATE file_name = VALUES(file_name), taken_down_by = VALUES(taken_down_by), taken_down_at = VALUES(taken_down_at)",
      [id, String(fileName || "").slice(0, 512), String(agentCode || "").slice(0, 32), db.nowDb()]
    );
    return;
  }
  const data = readTakedownFile();
  data[id] = { fileName: String(fileName || ""), by: String(agentCode || ""), at: new Date().toISOString() };
  writeTakedownFile(data);
}

async function takedownIds() {
  if (available) {
    const [rows] = await db.getPool().query("SELECT file_id FROM " + TAKEDOWNS);
    return new Set(rows.map((r) => String(r.file_id)));
  }
  return new Set(Object.keys(readTakedownFile()));
}

// ---- daily job claims ----

const memoryRuns = new Set();

// True for the first caller of (job, runKey) across all app processes, false
// for everyone after that. runKey is usually a date like "2026-12-04".
async function claimRun(job, runKey) {
  const key = String(job) + "|" + String(runKey);
  if (!available) {
    if (memoryRuns.has(key)) return false;
    memoryRuns.add(key);
    return true;
  }
  const [result] = await db.getPool().query(
    "INSERT IGNORE INTO " + JOB_RUNS + " (job, run_key, claimed_at) VALUES (?, ?, ?)",
    [String(job).slice(0, 64), String(runKey).slice(0, 64), db.nowDb()]
  );
  return result.affectedRows === 1;
}

// Gives a claim back, so a job that failed can run again on the next call.
async function releaseRun(job, runKey) {
  const key = String(job) + "|" + String(runKey);
  memoryRuns.delete(key);
  if (!available) return;
  await db.getPool().query("DELETE FROM " + JOB_RUNS + " WHERE job = ? AND run_key = ?", [String(job), String(runKey)]);
}

// ---- "leave this job alone until" ----

// For a job that an outside service told to wait. Kept with the claims (job
// "<job>:wait", run_key "<time> <note>"), so it also holds after a restart and
// for the other app processes.
async function pauseJob(job, until, note) {
  await claimRun(String(job) + ":wait", (until.toISOString() + " " + String(note || "").replace(/[^\x20-\x7e]/g, "")).trim());
}

// { until, note } while the job has to wait, otherwise null.
async function jobPause(job) {
  const name = String(job) + ":wait";
  let last = "";
  if (available) {
    const [rows] = await db.getPool().query("SELECT MAX(run_key) AS last FROM " + JOB_RUNS + " WHERE job = ?", [name]);
    last = String((rows[0] && rows[0].last) || "");
  } else {
    memoryRuns.forEach((key) => {
      if (key.startsWith(name + "|") && key.slice(name.length + 1) > last) last = key.slice(name.length + 1);
    });
  }
  const until = new Date(last.split(" ")[0]);
  return until.getTime() > Date.now() ? { until, note: last.split(" ").slice(1).join(" ") } : null;
}

// ---- one answer per client request ----

const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const memoryRequests = new Map();

function busyError() {
  const err = new Error("Permintaan yang sama masih diproses. Tunggu sebentar, lalu muat ulang halaman untuk cek hasilnya.");
  err.statusCode = 409;
  return err;
}

// Runs fn once per (kind, requestKey). When the same request arrives again
// (a phone retrying after "Koneksi terlalu lama"), the first answer is sent
// back instead of saving a second time. Requests without a valid key (older
// pages) just run.
async function runOnce(kind, requestKey, agentCode, fn) {
  const key = String(requestKey || "").trim();
  if (!REQUEST_KEY_RE.test(key)) return fn();
  const id = String(kind) + ":" + key;
  const owner = String(agentCode || "").toUpperCase().trim();

  if (!available) {
    const hit = memoryRequests.get(id);
    if (hit) {
      if (hit.owner !== owner) throw busyError();
      if (hit.done) return hit.result;
      throw busyError();
    }
    const entry = { owner, done: false, result: null, at: Date.now() };
    memoryRequests.set(id, entry);
    try {
      entry.result = await fn();
      entry.done = true;
      return entry.result;
    } catch (err) {
      memoryRequests.delete(id);
      throw err;
    } finally {
      const cutoff = Date.now() - 3 * 24 * 3600 * 1000;
      for (const [k, v] of memoryRequests) if (v.at < cutoff) memoryRequests.delete(k);
    }
  }

  const pool = db.getPool();
  const [inserted] = await pool.query(
    "INSERT IGNORE INTO " + REQUEST_KEYS + " (request_key, agent_code, status, created_at) VALUES (?, ?, 'running', ?)",
    [id, owner, db.nowDb()]
  );
  if (inserted.affectedRows !== 1) {
    const [rows] = await pool.query("SELECT agent_code, status, result FROM " + REQUEST_KEYS + " WHERE request_key = ?", [id]);
    const row = rows[0];
    if (row && row.agent_code === owner && row.status === "done") {
      try { return JSON.parse(row.result || "null"); } catch (e) { return { ok: true }; }
    }
    throw busyError();
  }
  let result;
  try {
    result = await fn();
  } catch (err) {
    await pool.query("DELETE FROM " + REQUEST_KEYS + " WHERE request_key = ?", [id]).catch(() => {});
    throw err;
  }
  await pool.query("UPDATE " + REQUEST_KEYS + " SET status = 'done', result = ? WHERE request_key = ?",
    [JSON.stringify(result === undefined ? null : result), id]).catch(() => {});
  return result;
}

// ---- cross-process lock ----

// Runs fn while holding a MySQL named lock, so a job runs in one app process
// at a time. Resolves to { locked: false } without running fn when another
// process holds it. Without MySQL the caller's own in-process guards apply.
// fn gets a function to call now and then in a job of minutes: MySQL closes a
// connection that is quiet for too long, and the lock would go with it.
async function withNamedLock(name, fn) {
  if (!available) return { locked: true, value: await fn(async () => {}) };
  const connection = await db.getPool().getConnection();
  let got = false;
  try {
    const [rows] = await connection.query("SELECT GET_LOCK(?, 0) AS got", ["hepi:" + name]);
    got = !!(rows[0] && Number(rows[0].got) === 1);
    if (!got) return { locked: false };
    return { locked: true, value: await fn(async () => { await connection.query("DO 0"); }) };
  } finally {
    if (got) await connection.query("SELECT RELEASE_LOCK(?)", ["hepi:" + name]).catch(() => {});
    connection.release();
  }
}

// Old claims and request answers are not needed after a few days.
async function cleanup() {
  if (!available) return { ok: true, skipped: true };
  const pool = db.getPool();
  const [a] = await pool.query("DELETE FROM " + REQUEST_KEYS + " WHERE created_at < ? LIMIT 5000",
    [db.toDbDateTime(new Date(Date.now() - 3 * 24 * 3600 * 1000))]);
  const [b] = await pool.query("DELETE FROM " + JOB_RUNS + " WHERE claimed_at < ? LIMIT 5000",
    [db.toDbDateTime(new Date(Date.now() - 60 * 24 * 3600 * 1000))]);
  return { ok: true, requestKeys: a.affectedRows, jobRuns: b.affectedRows };
}

module.exports = {
  TAKEDOWNS,
  JOB_RUNS,
  REQUEST_KEYS,
  ensureSchema,
  addTakedown,
  takedownIds,
  claimRun,
  releaseRun,
  pauseJob,
  jobPause,
  runOnce,
  withNamedLock,
  cleanup
};
