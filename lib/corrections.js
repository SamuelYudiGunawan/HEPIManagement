"use strict";

// Koreksi (FEATURE_KOREKSI): HPSAM and HPELS put right what an agent filled in
// wrongly in Aktivitas, and record who missed a meeting with izin or sakit
// (or was there but could not check in). Every change needs a reason and is
// kept in hepi_activity_corrections; the page shows the latest.
//
// Works on the MySQL tables only (ACTIVITY_STORAGE=mysql): there one row can be
// locked while it is changed, in a shared sheet it cannot.

const access = require("./access");
const activity = require("./activity");
const activityDb = require("./activityDb");
const activityExtra = require("./activityExtra");
const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const settings = require("./settings");
const { APP_START_MONTH } = require("./config");

const LOG = extraDb.TABLES.corrections.table;
const ABSENCES = extraDb.TABLES.meetingAbsences.table;
const LOG_LIMIT = 100;
const MAX_COUNT = 100000;
const MAX_TRIES = 6;
const FIELDS = [["listing", "Listing"], ["konten", "Konten"], ["posting", "Posting"], ["survey", "Survey"], ["closing", "Closing"]];
// Kept in hepi_activity_extra; only Target uses it.
const LEAD = ["lead", "Lead"];
const ABSEN_LABELS = { hadir: "Hadir", izin: "Izin", sakit: "Sakit", kosong: "Tidak ada catatan" };

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

async function requireUser(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (access.featuresFor(agent).koreksi !== true) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  if (!activityDb.enabled()) throw httpError(409, "Koreksi baru bisa dipakai setelah data Aktivitas disimpan di MySQL (ACTIVITY_STORAGE=mysql).");
  return String(agent.kode || "").toUpperCase().trim();
}

function firstDay() {
  return APP_START_MONTH + "-01";
}

// The agent and day being corrected.
async function readTarget(body) {
  const kode = String((body && body.kode) || "").toUpperCase().trim();
  const agent = (await agents.getAgentDataFromSheet())[kode];
  if (!agent) throw httpError(400, "Pilih agen dulu.");
  let tanggal;
  try {
    tanggal = dates.toDateKey(dates.parseDateInput(body.tanggal));
  } catch (err) {
    throw httpError(400, "Tanggal tidak valid.");
  }
  if (tanggal > dates.ymd(new Date())) throw httpError(400, "Tanggal belum lewat.");
  if (tanggal < firstDay()) throw httpError(400, "Tanggal paling awal " + dates.longDay(firstDay()) + ".");
  return { kode, nama: String(agent.nama || kode).slice(0, 160), tanggal };
}

function readReason(value) {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (text.length < 3) throw httpError(400, "Isi alasan koreksi.");
  if (text.length > 255) throw httpError(400, "Alasan maksimal 255 karakter.");
  return text;
}

function rowToCounts(row) {
  return row ? {
    listing: Number(row.listing_count), konten: Number(row.content_count), posting: Number(row.posting_count),
    survey: Number(row.survey_count), closing: Number(row.closing_count)
  } : null;
}

function countsText(counts) {
  return counts ? FIELDS.concat([LEAD]).map(([key, label]) => label + " " + counts[key]).join(", ") : "Belum diisi";
}

function absenText(state) {
  return ABSEN_LABELS[state.status] + (state.status === "hadir" ? " (" + state.poin + " poin)" : "");
}

// With a connection inside a transaction the rows stay locked until it ends.
async function readCounts(conn, target, lock) {
  const [rows] = await conn.query(
    "SELECT listing_count, content_count, posting_count, survey_count, closing_count FROM hepi_daily_activity"
      + " WHERE activity_date = ? AND agent_code = ?" + (lock ? " FOR UPDATE" : ""),
    [target.tanggal, target.kode]
  );
  const counts = rowToCounts(rows[0]);
  const lead = await activityExtra.leadOn(target.tanggal, target.kode, lock ? conn : null);
  if (!counts && !lead) return null;
  return Object.assign(counts || { listing: 0, konten: 0, posting: 0, survey: 0, closing: 0 }, { lead: lead || 0 });
}

async function readAbsen(conn, target, lock) {
  const params = [target.tanggal, target.kode], tail = lock ? " FOR UPDATE" : "";
  const [present] = await conn.query("SELECT points FROM hepi_meeting_attendance WHERE attendance_date = ? AND agent_code = ?" + tail, params);
  if (present.length) return { status: "hadir", poin: Number(present[0].points) };
  const [absent] = await conn.query("SELECT jenis FROM " + ABSENCES + " WHERE absence_date = ? AND agent_code = ?" + tail, params);
  return { status: absent.length ? String(absent[0].jenis) : "kosong", poin: 0 };
}

async function latest() {
  const [rows] = await extraDb.getPool().query(
    "SELECT id, jenis, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal, agent_code, agent_name, sebelum, sesudah, alasan, corrected_by, created_at FROM "
      + LOG + " ORDER BY id DESC LIMIT " + LOG_LIMIT
  );
  return rows.map((row) => ({
    id: Number(row.id), jenis: String(row.jenis), tanggal: String(row.tanggal), kode: String(row.agent_code), nama: String(row.agent_name),
    sebelum: String(row.sebelum), sesudah: String(row.sesudah), alasan: String(row.alasan), oleh: String(row.corrected_by),
    at: db.fromDbDateTime(row.created_at)
  }));
}

// The agents to choose from (those the Skor page counts) and the latest
// corrections.
async function page(agentCode) {
  await requireUser(agentCode);
  const map = await agents.getAgentDataFromSheet();
  const list = Object.keys(map).filter((kode) => activity.isScoredAgent(map[kode]))
    .map((kode) => ({ kode, nama: String(map[kode].nama || kode), aktif: agents.isAgentActive(map[kode]) }))
    .sort((a, b) => Number(b.aktif) - Number(a.aktif) || a.nama.localeCompare(b.nama, "id"));
  return { agents: list, today: dates.ymd(new Date()), first: firstDay(), log: await latest() };
}

async function day(target) {
  const pool = extraDb.getPool();
  const [counts, absen, current] = await Promise.all([readCounts(pool, target), readAbsen(pool, target), settings.load()]);
  return {
    kode: target.kode,
    nama: target.nama,
    tanggal: target.tanggal,
    aktivitas: counts,
    absen,
    // Today's schedule: a day off it is still allowed (the meeting may have moved).
    hariMeeting: settings.HARI[current.meeting.hari],
    isHariMeeting: new Date(target.tanggal + "T00:00:00Z").getUTCDay() === current.meeting.hari,
    poin: current.meeting.poin
  };
}

async function get(agentCode, body) {
  await requireUser(agentCode);
  return day(await readTarget(body));
}

// Runs `change` and writes the log in one transaction: a correction without
// its log line cannot happen. change(conn) returns [before, after] as texts.
async function correct(kode, jenis, target, alasan, change) {
  for (let tries = 1; ; tries++) {
    try {
      await correctOnce(kode, jenis, target, alasan, change);
      break;
    } catch (err) {
      // Two people correcting the same empty day block each other, and MySQL
      // undoes one of them. That one starts over and sees what the other saved.
      if (!err || err.code !== "ER_LOCK_DEADLOCK" || tries >= MAX_TRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 40 * tries));
    }
  }
  return { hari: await day(target), log: await latest() };
}

async function correctOnce(kode, jenis, target, alasan, change) {
  const conn = await extraDb.getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [sebelum, sesudah] = await change(conn);
    if (sebelum === sesudah) throw httpError(400, "Tidak ada yang berubah.");
    await conn.query(
      "INSERT INTO " + LOG + " (jenis, tanggal, agent_code, agent_name, sebelum, sesudah, alasan, corrected_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [jenis, target.tanggal, target.kode, target.nama, sebelum, sesudah, alasan, kode, db.nowDb()]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

function readCount(value, label) {
  const text = String(value == null ? "" : value).trim();
  const n = Number(text);
  // Below zero is allowed: the office already used it to take points back.
  if (!/^-?\d+$/.test(text) || Math.abs(n) > MAX_COUNT) throw httpError(400, label + " harus angka.");
  return n;
}

async function saveActivity(agentCode, body) {
  const kode = await requireUser(agentCode);
  const target = await readTarget(body);
  const counts = {};
  FIELDS.forEach(([key, label]) => { counts[key] = readCount(body[key], label); });
  counts.lead = readCount(body.lead, LEAD[1]);
  const alasan = readReason(body.alasan);
  return correct(kode, "aktivitas", target, alasan, async (conn) => {
    const before = await readCounts(conn, target, true);
    if (!before && !FIELDS.concat([LEAD]).some(([key]) => counts[key])) throw httpError(400, "Tidak ada yang berubah.");
    const values = FIELDS.map(([key]) => counts[key]);
    // Stored scores are cleared, so the day is counted from the new numbers.
    await conn.query(
      "INSERT INTO hepi_daily_activity (submitted_at, activity_date, agent_code, agent_name, listing_count, content_count, posting_count, survey_count, closing_count)"
        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE listing_count = VALUES(listing_count), content_count = VALUES(content_count),"
        + " posting_count = VALUES(posting_count), survey_count = VALUES(survey_count), closing_count = VALUES(closing_count),"
        + " listing_score = NULL, content_score = NULL, posting_score = NULL, survey_score = NULL, closing_score = NULL, total_score = NULL",
      [new Date().toISOString(), target.tanggal, target.kode, target.nama].concat(values)
    );
    if (counts.lead !== (before ? before.lead : 0)) await activityExtra.saveLead(conn, target.tanggal, target.kode, counts.lead);
    return [countsText(before), countsText(counts)];
  });
}

async function saveAbsen(agentCode, body) {
  const kode = await requireUser(agentCode);
  const target = await readTarget(body);
  const status = String((body && body.status) || "");
  if (!Object.prototype.hasOwnProperty.call(ABSEN_LABELS, status)) throw httpError(400, "Pilih status absen.");
  const alasan = readReason(body.alasan);
  const { meeting } = await settings.load();
  return correct(kode, "absen", target, alasan, async (conn) => {
    const before = await readAbsen(conn, target, true);
    // Already so: a check-in keeps its own points and time.
    if (before.status === status) return ["", ""];
    const key = [target.tanggal, target.kode];
    await conn.query("DELETE FROM hepi_meeting_attendance WHERE attendance_date = ? AND agent_code = ?", key);
    await conn.query("DELETE FROM " + ABSENCES + " WHERE absence_date = ? AND agent_code = ?", key);
    if (status === "hadir") {
      await conn.query(
        "INSERT INTO hepi_meeting_attendance (attendance_date, agent_code, agent_name, submitted_at, points) VALUES (?, ?, ?, ?, ?)",
        key.concat([target.nama, new Date().toISOString(), meeting.poin])
      );
    } else if (status !== "kosong") {
      await conn.query(
        "INSERT INTO " + ABSENCES + " (absence_date, agent_code, agent_name, jenis, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        key.concat([target.nama, status, kode, db.nowDb()])
      );
    }
    return [absenText(before), absenText({ status, poin: meeting.poin })];
  });
}

module.exports = { page, get, saveActivity, saveAbsen };
