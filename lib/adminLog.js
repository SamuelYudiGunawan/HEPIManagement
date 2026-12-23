"use strict";

// Log Harian: adminkantor send one log per day (jam masuk, jam keluar,
// aktivitas hari ini) instead of the agents' Aktivitas. The log cannot be
// edited; a super code (HPSAM, HPELS) can delete a day's log so it can be
// sent again. Super codes see every adminkantor's logs on the same page.

const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const push = require("./push");
const supportDb = require("./supportDb");

const TABLE = extraDb.TABLES.adminLog.table;
const MAX_AKTIVITAS = 5000;
const MAX_SUMMARY_DAYS = 62;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function codeOf(agent) {
  return String((agent && agent.kode) || "").toUpperCase().trim();
}

function isAdminKantor(agent) {
  return String((agent && agent.status) || "").toLowerCase().trim() === "adminkantor";
}

// Adminkantor who fill in Log Harian (and no longer get the 22:00 Aktivitas
// reminder).
function usesLog(agent) {
  return isAdminKantor(agent) && agents.featureVisible("adminLog", agent) && extraDb.enabled();
}

// Super codes who see every adminkantor's logs.
function canSummarize(agent) {
  return agents.isSuper(agent) && agents.featureVisible("adminLog", agent) && extraDb.enabled();
}

function canOpen(agent) {
  return usesLog(agent) || canSummarize(agent);
}

function minutesOf(time) {
  const m = TIME_RE.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}

function rowToLog(row) {
  return {
    id: Number(row.id),
    tanggal: String(row.log_date || "").slice(0, 10),
    kode: String(row.agent_code || ""),
    nama: String(row.agent_name || ""),
    jamMasuk: String(row.jam_masuk || ""),
    jamKeluar: String(row.jam_keluar || ""),
    aktivitas: String(row.aktivitas || ""),
    createdAt: db.fromDbDateTime(row.created_at)
  };
}

const COLUMNS = "id, log_date, agent_code, agent_name, jam_masuk, jam_keluar, aktivitas, created_at";

function addDays(dateKey, days) {
  const d = new Date(dateKey + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function loadAgent(agentCode) {
  return agents.requireAgent(agentCode);
}

// What the page needs: the form (today's log, if sent, and the last 30
// days) for adminkantor; the summary for super codes. With query.preview a
// super code gets the empty form instead, to see what adminkantor see; the
// page shows it read-only and submit() still refuses anyone else.
async function getPage(agentCode, query) {
  extraDb.requireEnabled();
  const agent = await loadAgent(agentCode);
  if (!canOpen(agent)) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  const today = dates.ymd(new Date());
  if (query && query.preview === true && canSummarize(agent)) {
    return { mode: "form", preview: true, nama: agent.nama || codeOf(agent), today, todayLog: null, logs: [] };
  }
  if (usesLog(agent)) {
    const kode = codeOf(agent);
    const [rows] = await extraDb.getPool().query(
      "SELECT " + COLUMNS + " FROM " + TABLE + " WHERE agent_code = ? AND log_date >= ? ORDER BY log_date DESC",
      [kode, addDays(today, -30)]
    );
    const logs = rows.map(rowToLog);
    return {
      mode: "form",
      nama: agent.nama || kode,
      today,
      todayLog: logs.find((log) => log.tanggal === today) || null,
      logs
    };
  }
  return Object.assign({ mode: "summary", today }, await summary(agent, query || {}, today));
}

async function summary(agent, query, today) {
  let to = DATE_RE.test(String(query.to || "")) ? String(query.to) : today;
  let from = DATE_RE.test(String(query.from || "")) ? String(query.from) : addDays(to, -6);
  if (from > to) { const swap = from; from = to; to = swap; }
  if (addDays(from, MAX_SUMMARY_DAYS - 1) < to) from = addDays(to, -(MAX_SUMMARY_DAYS - 1));
  const kode = String(query.kode || "").toUpperCase().trim();
  const params = [from, to];
  let where = "log_date BETWEEN ? AND ?";
  if (kode) {
    where += " AND agent_code = ?";
    params.push(kode);
  }
  const [rows] = await extraDb.getPool().query(
    "SELECT " + COLUMNS + " FROM " + TABLE + " WHERE " + where + " ORDER BY log_date DESC, agent_name ASC",
    params
  );
  const agentMap = await agents.getAgentDataFromSheet();
  const staff = Object.keys(agentMap)
    .map((key) => agentMap[key])
    .filter((a) => isAdminKantor(a) && agents.isAgentActive(a))
    .map((a) => ({ kode: codeOf(a), nama: a.nama || codeOf(a) }))
    .sort((a, b) => a.nama.localeCompare(b.nama));
  const logs = rows.map(rowToLog);
  // Who has not sent today's log yet (shown only when today is in range).
  let missingToday = null;
  if (from <= today && today <= to) {
    const sent = new Set(logs.filter((log) => log.tanggal === today).map((log) => log.kode));
    missingToday = staff.filter((a) => (!kode || a.kode === kode) && !sent.has(a.kode));
  }
  return { from, to, kode, staff, logs, missingToday };
}

async function submit(agentCode, body) {
  extraDb.requireEnabled();
  const agent = await loadAgent(agentCode);
  if (!usesLog(agent)) throw httpError(403, "Log Harian hanya untuk admin kantor.");
  body = body || {};
  const today = dates.ymd(new Date());
  // The page sends the date it showed: a page left open past midnight must
  // not file yesterday's work under today.
  if (body.tanggal && String(body.tanggal) !== today) {
    throw httpError(400, "Tanggal sudah berganti. Muat ulang halaman, Log Harian hanya untuk hari ini (" + today + ").");
  }
  const jamMasuk = String(body.jamMasuk || "").trim();
  const jamKeluar = String(body.jamKeluar || "").trim();
  const aktivitas = String(body.aktivitas || "").replace(/\r\n/g, "\n").trim();
  if (!TIME_RE.test(jamMasuk)) throw httpError(400, "Isi jam masuk (contoh 08:30).");
  if (!TIME_RE.test(jamKeluar)) throw httpError(400, "Isi jam keluar (contoh 17:00).");
  if (minutesOf(jamKeluar) <= minutesOf(jamMasuk)) throw httpError(400, "Jam keluar harus setelah jam masuk.");
  if (!aktivitas) throw httpError(400, "Isi aktivitas hari ini.");
  if (aktivitas.length > MAX_AKTIVITAS) throw httpError(400, "Aktivitas maksimal " + MAX_AKTIVITAS + " karakter.");
  const kode = codeOf(agent);
  try {
    await extraDb.getPool().query(
      "INSERT INTO " + TABLE + " (log_date, agent_code, agent_name, jam_masuk, jam_keluar, aktivitas, created_at)"
        + " VALUES (?, ?, ?, ?, ?, ?, ?)",
      [today, kode, String(agent.nama || kode).slice(0, 160), jamMasuk, jamKeluar, aktivitas, db.nowDb()]
    );
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") throw httpError(409, "Log Harian hari ini sudah dikirim.");
    throw err;
  }
  return { ok: true, tanggal: today };
}

async function remove(agentCode, id) {
  extraDb.requireEnabled();
  const agent = await loadAgent(agentCode);
  if (!canSummarize(agent)) throw httpError(403, "Hanya HPSAM/HPELS yang bisa menghapus Log Harian.");
  const logId = Number(id);
  if (!Number.isInteger(logId) || logId < 1) throw httpError(400, "Log tidak valid.");
  const [result] = await extraDb.getPool().query("DELETE FROM " + TABLE + " WHERE id = ?", [logId]);
  if (!result.affectedRows) throw httpError(404, "Log sudah tidak ada.");
  return { ok: true };
}

function monthMeta(year, month) {
  const monthKey = year + "-" + String(month).padStart(2, "0");
  return {
    monthKey,
    bulan: dates.BULAN[month - 1] + " " + year,
    daysInMonth: new Date(Date.UTC(year, month, 0)).getUTCDate()
  };
}

// History for adminkantor who use Log Harian: this month and last month, in
// the same shape as the agents' Aktivitas history.
async function history(agent) {
  extraDb.requireEnabled();
  const kode = codeOf(agent);
  const p = dates.partsInTz(new Date());
  const metas = [
    monthMeta(p.month === 1 ? p.year - 1 : p.year, p.month === 1 ? 12 : p.month - 1),
    monthMeta(p.year, p.month)
  ];
  const [rows] = await extraDb.getPool().query(
    "SELECT " + COLUMNS + " FROM " + TABLE + " WHERE agent_code = ? AND log_date >= ? ORDER BY log_date",
    [kode, metas[0].monthKey + "-01"]
  );
  const byMonth = {};
  metas.forEach((m) => { byMonth[m.monthKey] = Object.assign({ filled: {} }, m); });
  rows.map(rowToLog).forEach((log) => {
    const month = byMonth[log.tanggal.slice(0, 7)];
    if (month) month.filled[log.tanggal] = { jamMasuk: log.jamMasuk, jamKeluar: log.jamKeluar, aktivitas: log.aktivitas };
  });
  return {
    kind: "adminLog",
    nama: agent.nama || kode,
    kode,
    today: dates.ymd(new Date()),
    months: metas.map((m) => byMonth[m.monthKey])
  };
}

// ---- reminder: Mon-Fri from 16:45, Saturday from 14:45 (WIB) ----

const REMINDER_START = { Mon: 16 * 60 + 45, Tue: 16 * 60 + 45, Wed: 16 * 60 + 45, Thu: 16 * 60 + 45, Fri: 16 * 60 + 45, Sat: 14 * 60 + 45 };
// The cron runs every 10 minutes; a run more than 15 minutes late is skipped
// rather than reminding about "jam 5" after five.
const REMINDER_WINDOW_MINUTES = 15;

// Working day (the days with a reminder) and no log sent yet, for Pengingat.
async function needsLogToday(agent, now) {
  if (!usesLog(agent) || REMINDER_START[dates.partsInTz(now).weekday] == null) return false;
  const [rows] = await extraDb.getPool().query(
    "SELECT 1 FROM " + TABLE + " WHERE log_date = ? AND agent_code = ? LIMIT 1", [dates.ymd(now), codeOf(agent)]
  );
  return !rows.length;
}

function reminderText(weekday) {
  return weekday === "Sat"
    ? "Sebentar lagi jam 3 jangan lupa isi aktivitas"
    : "Sebentar lagi jam 5 jangan lupa isi aktivitas";
}

async function handleReminderCron(now) {
  const current = now instanceof Date ? now : new Date();
  const parts = dates.partsInTz(current);
  const start = REMINDER_START[parts.weekday];
  const minute = parts.hour * 60 + parts.minute;
  if (start == null || minute < start || minute >= start + REMINDER_WINDOW_MINUTES) {
    return { ok: true, skipped: true, reason: "outside_reminder_time" };
  }
  if (!extraDb.enabled()) return { ok: true, skipped: true, reason: "no_database" };
  const today = dates.ymd(current);
  const agentMap = await agents.getAgentDataFromSheet();
  const staff = Object.keys(agentMap).map((key) => agentMap[key])
    .filter((a) => agents.isAgentActive(a) && usesLog(a));
  if (!staff.length) return { ok: true, skipped: true, reason: "nobody_uses_log" };
  const [rows] = await extraDb.getPool().query(
    "SELECT agent_code FROM " + TABLE + " WHERE log_date = ?", [today]
  );
  const sent = new Set(rows.map((row) => String(row.agent_code || "").toUpperCase()));
  const missing = staff.filter((a) => !sent.has(codeOf(a)));
  let notified = 0;
  for (const a of missing) {
    if (!(await supportDb.claimRun("adminlog-reminder", today + "|" + codeOf(a)))) continue;
    await push.notifyAgent(codeOf(a), {
      title: "Log Harian",
      body: reminderText(parts.weekday),
      url: "/log-harian"
    });
    notified++;
  }
  return { ok: true, date: today, missing: missing.length, notified };
}

module.exports = {
  MAX_AKTIVITAS,
  usesLog,
  needsLogToday,
  canSummarize,
  canOpen,
  getPage,
  submit,
  remove,
  history,
  handleReminderCron,
  reminderText
};
