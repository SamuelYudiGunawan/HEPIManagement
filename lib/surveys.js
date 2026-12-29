"use strict";

// Jadwal Survey (FEATURE_SURVEY): an agent's survey appointments, each with
// a client (one of their leads, or a name typed in), a date and time, and
// optionally a listing and a meeting place. Like Leads, each agent sees and
// changes only their own.
//
// Reminders by push: 19:00 the evening before and 07:00 on the day (one
// message listing the day's surveys), and 1 hour before each survey. With
// FEATURE_SURVEY_CALENDAR the appointments are also kept in the agent's
// Google Calendar (lib/calendar.js).

const access = require("./access");
const agents = require("./agents");
const calendar = require("./calendar");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const leads = require("./leads");
const listings = require("./listings");
const push = require("./push");
const supportDb = require("./supportDb");

const T = extraDb.TABLES;
const SURVEYS = T.surveys.table;
const LEADS = T.leads.table;
const NOTES = T.leadNotes.table;
const LINKS = T.leadListings.table;

const STATUSES = ["terjadwal", "selesai", "batal"];
// How a finished survey went. The same labels are in jadwal.html and leads.html.
const HASIL = { tertarik: "Tertarik", nego: "Nego", tidakcocok: "Tidak cocok" };
const LIMITS = { nama: 160, hp: 32, lokasi: 255, catatan: 2000, hasil: 1000 };
const MAX_UPCOMING = 300;
const HISTORY_DAYS = 60;
const MAX_LEAD_LINKS = 50;
const SYNC_WAIT_MS = 12000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const FILE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const HARI = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function codeOf(agent) {
  return String((agent && agent.kode) || "").toUpperCase().trim();
}

function canUse(agent) {
  return access.featuresFor(agent).survey === true;
}

async function requireUser(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (!canUse(agent)) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  return agent;
}

function pool() {
  return extraDb.getPool();
}

function addDays(dateKey, days) {
  const d = new Date(dateKey + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// "Sab, 27 Des 10:00"
function formatWhen(dateKey, time) {
  const d = new Date(String(dateKey).slice(0, 10) + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return String(dateKey) + " " + time;
  return HARI[d.getUTCDay()] + ", " + d.getUTCDate() + " " + BULAN[d.getUTCMonth()] + " " + time;
}

function startEpoch(dateKey, time) {
  return Date.parse(String(dateKey).slice(0, 10) + "T" + time + ":00+07:00");
}

// ---- reading input ----

function text(value, max, label) {
  const out = String(value == null ? "" : value).replace(/\r\n?/g, "\n").trim();
  if (out.length > max) throw httpError(400, label + " maksimal " + max + " karakter.");
  return out;
}

function oneLine(value, max, label) {
  return text(String(value == null ? "" : value).replace(/\s+/g, " "), max, label);
}

function readHp(value) {
  const hp = oneLine(value, LIMITS.hp, "No HP");
  if (!hp) return "";
  if (!/^[+0-9 ().-]+$/.test(hp)) throw httpError(400, "No HP hanya boleh angka.");
  const digits = hp.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) throw httpError(400, "No HP harus 8-15 angka.");
  return hp;
}

function readId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw httpError(400, (label || "Jadwal") + " tidak valid.");
  return id;
}

function readDate(value, label) {
  const v = String(value == null ? "" : value).trim();
  if (!DATE_RE.test(v) || Number.isNaN(Date.parse(v + "T00:00:00Z")) || new Date(v + "T00:00:00Z").toISOString().slice(0, 10) !== v) {
    throw httpError(400, (label || "Tanggal survey") + " tidak valid.");
  }
  return v;
}

function readTime(value) {
  const v = String(value == null ? "" : value).trim();
  if (!TIME_RE.test(v)) throw httpError(400, "Jam survey tidak valid.");
  return v;
}

function readDurasi(value) {
  if (value === "" || value == null) return 60;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 15 || n > 600) throw httpError(400, "Lama survey 15-600 menit.");
  return n;
}

// ---- rows ----

const COLUMNS = "s.id, s.agent_code, s.lead_id, s.klien_nama, s.klien_hp, s.survey_date, s.survey_time, s.durasi,"
  + " s.file_id, s.lokasi, s.catatan, s.status, s.gcal_event_id, s.gcal_state, s.gcal_error, s.created_at, s.updated_at,"
  + " s.hasil, s.hasil_catatan,"
  + " l.nama AS lead_nama, l.hp AS lead_hp, l.status AS lead_status";

function fromClause() {
  return " FROM " + SURVEYS + " s LEFT JOIN " + LEADS + " l ON l.id = s.lead_id AND l.agent_code = s.agent_code";
}

function rowToSurvey(row, byId) {
  const fileId = row.file_id ? String(row.file_id) : "";
  const item = fileId && byId ? byId[fileId] : null;
  return {
    id: Number(row.id),
    leadId: row.lead_id == null ? null : Number(row.lead_id),
    klien: String(row.lead_nama || row.klien_nama || ""),
    hp: String(row.lead_id != null && row.lead_nama != null ? row.lead_hp || "" : row.klien_hp || ""),
    klienNama: String(row.klien_nama || ""),
    klienHp: String(row.klien_hp || ""),
    tanggal: String(row.survey_date).slice(0, 10),
    jam: String(row.survey_time || ""),
    durasi: Number(row.durasi) || 60,
    fileId,
    listing: fileId ? (item ? leads.listingSummary(item) : (byId ? { fileId, missing: true } : { fileId })) : null,
    lokasi: String(row.lokasi || ""),
    catatan: String(row.catatan || ""),
    status: String(row.status || "terjadwal"),
    hasil: String(row.hasil || ""),
    hasilCatatan: String(row.hasil_catatan || ""),
    gcal: { state: String(row.gcal_state || ""), error: String(row.gcal_error || ""), linked: !!row.gcal_event_id },
    updatedAt: db.fromDbDateTime(row.updated_at)
  };
}

async function listingMap(rows) {
  if (!rows.some((row) => row.file_id)) return {};
  try {
    const byId = {};
    (await listings.getListings()).forEach((item) => { byId[item.fileId] = item; });
    return byId;
  } catch (err) {
    return null;
  }
}

async function findOwn(kode, id, connection) {
  const [rows] = await (connection || pool()).query(
    "SELECT " + COLUMNS + fromClause() + " WHERE s.id = ? AND s.agent_code = ?", [id, kode]
  );
  if (!rows.length) throw httpError(404, "Jadwal survey tidak ditemukan.");
  return rows[0];
}

async function findOwnLead(kode, leadId, connection) {
  const [rows] = await (connection || pool()).query(
    "SELECT id, nama, hp, status FROM " + LEADS + " WHERE id = ? AND agent_code = ?", [leadId, kode]
  );
  if (!rows.length) throw httpError(404, "Lead tidak ditemukan.");
  return rows[0];
}

async function leadNote(connection, leadId, kode, note) {
  await connection.query(
    "INSERT INTO " + NOTES + " (lead_id, agent_code, kind, note, created_at) VALUES (?, ?, 'survey', ?, ?)",
    [leadId, kode, note, db.nowDb()]
  );
  await connection.query("UPDATE " + LEADS + " SET updated_at = ? WHERE id = ?", [db.nowDb(), leadId]);
}

// ---- reading ----

// Everything from 60 days ago on, plus the agent's open leads for the form
// and the Google Calendar state.
async function list(agentCode) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const today = dates.ymd(new Date());
  const [rows] = await pool().query(
    "SELECT " + COLUMNS + fromClause() + " WHERE s.agent_code = ? AND s.survey_date >= ?"
      + " ORDER BY s.survey_date ASC, s.survey_time ASC, s.id ASC LIMIT " + MAX_UPCOMING,
    [kode, addDays(today, -HISTORY_DAYS)]
  );
  const byId = await listingMap(rows);
  let leadOptions = [];
  if (access.featuresFor(agent).leads) {
    const [leadRows] = await pool().query(
      "SELECT id, nama, hp, status FROM " + LEADS + " WHERE agent_code = ? AND status <> 'batal'"
        + " ORDER BY is_hot DESC, updated_at DESC LIMIT 500",
      [kode]
    );
    leadOptions = leadRows.map((row) => ({ id: Number(row.id), nama: String(row.nama), hp: String(row.hp || ""), status: String(row.status) }));
  }
  return {
    today,
    now: new Date().toISOString(),
    surveys: rows.map((row) => rowToSurvey(row, byId)),
    leads: leadOptions,
    calendar: await calendar.statusFor(agent)
  };
}

async function searchListings(agentCode, query) {
  await requireUser(agentCode);
  return leads.findListings(query);
}

// ---- writing ----

async function readFields(kode, body, connection) {
  const fields = {
    lead_id: null,
    klien_nama: "",
    klien_hp: "",
    survey_date: readDate(body.tanggal),
    survey_time: readTime(body.jam),
    durasi: readDurasi(body.durasi),
    file_id: null,
    lokasi: oneLine(body.lokasi, LIMITS.lokasi, "Lokasi"),
    catatan: text(body.catatan, LIMITS.catatan, "Catatan")
  };
  let lead = null;
  if (body.leadId != null && body.leadId !== "") {
    lead = await findOwnLead(kode, readId(body.leadId, "Lead"), connection);
    fields.lead_id = Number(lead.id);
  } else {
    fields.klien_nama = oneLine(body.klienNama, LIMITS.nama, "Nama klien");
    fields.klien_hp = readHp(body.klienHp);
    if (!fields.klien_nama) throw httpError(400, "Pilih lead atau isi nama klien.");
  }
  const fileId = String(body.fileId == null ? "" : body.fileId).trim();
  if (fileId) {
    if (!FILE_ID_RE.test(fileId)) throw httpError(400, "Listing tidak valid.");
    fields.file_id = fileId;
  }
  return { fields, lead };
}

async function listingLabel(fileId) {
  if (!fileId) return "";
  try {
    const item = await listings.cachedListing(fileId);
    return item ? String(item.area || item.fileName || "") : "";
  } catch (e) {
    return "";
  }
}

// Offer the survey's listing to the lead, as "Tawarkan listing" does.
async function linkListing(connection, leadId, fileId) {
  if (!fileId) return;
  const [[count]] = await connection.query("SELECT COUNT(*) AS n FROM " + LINKS + " WHERE lead_id = ?", [leadId]);
  if (Number(count.n) >= MAX_LEAD_LINKS) return;
  await connection.query("INSERT IGNORE INTO " + LINKS + " (lead_id, file_id, created_at) VALUES (?, ?, ?)", [leadId, fileId, db.nowDb()]);
}

// Wait briefly for Google so the page can show the result; a slow Google
// leaves the survey "pending" for the cron.
async function syncAfterChange(id) {
  let timer;
  try {
    return await Promise.race([
      calendar.syncOne(id),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ state: "pending" }), SYNC_WAIT_MS); })
    ]);
  } catch (e) {
    return { state: "pending" };
  } finally {
    clearTimeout(timer);
  }
}

async function result(kode, id) {
  const row = await findOwn(kode, id);
  return { ok: true, id, survey: rowToSurvey(row, await listingMap([row])) };
}

async function save(agentCode, body) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  body = body || {};
  const today = dates.ymd(new Date());
  const connected = await calendar.isConnected(kode);
  const gcalState = connected ? "pending" : "";

  if (body.id == null || body.id === "") {
    const { fields } = await readFields(kode, body);
    if (fields.survey_date < today) throw httpError(400, "Tanggal survey sudah lewat.");
    const place = await listingLabel(fields.file_id);
    const now = db.nowDb();
    const id = await db.withTransaction(async (connection) => {
      const [res] = await connection.query(
        "INSERT INTO " + SURVEYS + " (agent_code, lead_id, klien_nama, klien_hp, survey_date, survey_time, durasi, file_id, lokasi,"
          + " catatan, status, gcal_state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'terjadwal', ?, ?, ?)",
        [kode, fields.lead_id, fields.klien_nama, fields.klien_hp, fields.survey_date, fields.survey_time, fields.durasi,
          fields.file_id, fields.lokasi, fields.catatan, gcalState, now, now]
      );
      if (fields.lead_id) {
        const lead = await findOwnLead(kode, fields.lead_id, connection);
        await leadNote(connection, fields.lead_id, kode, "Survey dijadwalkan: " + formatWhen(fields.survey_date, fields.survey_time)
          + (place ? " · " + place : ""));
        if (lead.status === "baru" || lead.status === "dihubungi") {
          await connection.query("UPDATE " + LEADS + " SET status = 'survey' WHERE id = ?", [fields.lead_id]);
          await connection.query(
            "INSERT INTO " + NOTES + " (lead_id, agent_code, kind, note, created_at) VALUES (?, ?, 'status', ?, ?)",
            [fields.lead_id, kode, "Status: " + (lead.status === "baru" ? "Baru" : "Dihubungi") + " → Survey", db.nowDb()]
          );
        }
        await linkListing(connection, fields.lead_id, fields.file_id);
      }
      return Number(res.insertId);
    });
    if (connected) await syncAfterChange(id);
    return result(kode, id);
  }

  const id = readId(body.id);
  await db.withTransaction(async (connection) => {
    const current = await findOwn(kode, id, connection);
    const { fields } = await readFields(kode, body, connection);
    const oldDate = String(current.survey_date).slice(0, 10);
    const moved = fields.survey_date !== oldDate || fields.survey_time !== current.survey_time;
    if (moved && fields.survey_date < today) throw httpError(400, "Tanggal survey sudah lewat.");
    await connection.query(
      "UPDATE " + SURVEYS + " SET lead_id = ?, klien_nama = ?, klien_hp = ?, survey_date = ?, survey_time = ?, durasi = ?,"
        + " file_id = ?, lokasi = ?, catatan = ?, gcal_state = ?, updated_at = ? WHERE id = ? AND agent_code = ?",
      [fields.lead_id, fields.klien_nama, fields.klien_hp, fields.survey_date, fields.survey_time, fields.durasi,
        fields.file_id, fields.lokasi, fields.catatan, gcalState, db.nowDb(), id, kode]
    );
    if (fields.lead_id && moved) {
      await leadNote(connection, fields.lead_id, kode, "Survey dipindah: " + formatWhen(oldDate, current.survey_time)
        + " → " + formatWhen(fields.survey_date, fields.survey_time));
    }
    if (fields.lead_id && fields.file_id && fields.file_id !== current.file_id) await linkListing(connection, fields.lead_id, fields.file_id);
  });
  if (connected) await syncAfterChange(id);
  return result(kode, id);
}

const STATUS_NOTES = { selesai: "Survey selesai", batal: "Survey dibatalkan", terjadwal: "Survey dijadwalkan lagi" };

// How it went, sent with Selesai or added to a finished survey later. null
// when the page did not say anything about it.
function readHasil(body) {
  if (body.hasil === undefined && body.hasilCatatan === undefined) return null;
  const hasil = String(body.hasil || "").toLowerCase().trim();
  if (hasil && !Object.prototype.hasOwnProperty.call(HASIL, hasil)) throw httpError(400, "Hasil survey tidak valid.");
  return { hasil: hasil || null, catatan: text(body.hasilCatatan, LIMITS.hasil, "Catatan hasil") || null };
}

function hasilText(result) {
  return [result.hasil ? HASIL[result.hasil] : "", result.catatan || ""].filter(Boolean).join(" · ");
}

// What a survey's result does to its lead: a buyer who negotiates moves to
// Negosiasi, and the next follow-up can be planned right away.
async function applyHasilToLead(connection, kode, leadId, status, result, followup) {
  if (result && result.hasil === "nego" && ["baru", "dihubungi", "survey"].indexOf(status) >= 0) {
    await connection.query("UPDATE " + LEADS + " SET status = 'negosiasi' WHERE id = ? AND agent_code = ?", [leadId, kode]);
    await connection.query(
      "INSERT INTO " + NOTES + " (lead_id, agent_code, kind, note, created_at) VALUES (?, ?, 'status', ?, ?)",
      [leadId, kode, "Status: " + leads.STATUS_LABELS[status] + " → " + leads.STATUS_LABELS.negosiasi, db.nowDb()]
    );
  }
  if (followup) {
    await connection.query("UPDATE " + LEADS + " SET next_followup = ? WHERE id = ? AND agent_code = ?", [followup, leadId, kode]);
    await connection.query(
      "INSERT INTO " + NOTES + " (lead_id, agent_code, kind, note, created_at) VALUES (?, ?, 'followup', ?, ?)",
      [leadId, kode, "Follow-up berikutnya: " + followup, db.nowDb()]
    );
  }
}

async function setStatus(agentCode, body) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  body = body || {};
  const id = readId(body.id);
  const status = String(body.status || "").toLowerCase().trim();
  if (STATUSES.indexOf(status) < 0) throw httpError(400, "Status tidak valid.");
  const outcome = status === "selesai" ? readHasil(body) : null;
  const followup = status === "selesai" && body.nextFollowup ? readDate(body.nextFollowup, "Tanggal follow-up") : null;
  const connected = await calendar.isConnected(kode);
  const changed = await db.withTransaction(async (connection) => {
    const current = await findOwn(kode, id, connection);
    const statusChanged = current.status !== status;
    const newHasil = !!outcome && (outcome.hasil !== (current.hasil || null) || outcome.catatan !== (current.hasil_catatan || null));
    if (!statusChanged && !newHasil && !followup) return false;
    // A survey that is planned again, or cancelled, has no result.
    const kept = status !== "selesai" ? { hasil: null, catatan: null }
      : outcome || { hasil: current.hasil || null, catatan: current.hasil_catatan || null };
    await connection.query(
      "UPDATE " + SURVEYS + " SET status = ?, hasil = ?, hasil_catatan = ?, gcal_state = ?, updated_at = ? WHERE id = ? AND agent_code = ?",
      [status, kept.hasil, kept.catatan, statusChanged ? (connected ? "pending" : "") : current.gcal_state, db.nowDb(), id, kode]
    );
    if (current.lead_id && current.lead_nama != null) {
      const leadId = Number(current.lead_id);
      const when = formatWhen(current.survey_date, current.survey_time);
      const said = newHasil ? hasilText(kept) : "";
      if (statusChanged) await leadNote(connection, leadId, kode, STATUS_NOTES[status] + ": " + when + (said ? "\nHasil: " + said : ""));
      else if (newHasil) await leadNote(connection, leadId, kode, "Hasil survey " + when + ": " + (said || "dihapus"));
      await applyHasilToLead(connection, kode, leadId, String(current.lead_status || ""), newHasil ? kept : null, followup);
    }
    return statusChanged;
  });
  if (changed && connected) await syncAfterChange(id);
  return result(kode, id);
}

async function remove(agentCode, body) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const id = readId(body && body.id);
  const eventId = await db.withTransaction(async (connection) => {
    const current = await findOwn(kode, id, connection);
    await connection.query("DELETE FROM " + SURVEYS + " WHERE id = ? AND agent_code = ?", [id, kode]);
    if (current.lead_id && current.lead_nama != null && current.status === "terjadwal") {
      await leadNote(connection, Number(current.lead_id), kode,
        "Jadwal survey dihapus: " + formatWhen(current.survey_date, current.survey_time));
    }
    return current.gcal_event_id || "";
  });
  await calendar.deleteEventFor(kode, eventId);
  return { ok: true };
}

// ---- reminders ----

function surveyLine(row) {
  const klien = String(row.lead_nama || row.klien_nama || "Klien");
  const place = String(row.place || row.lokasi || "");
  return row.survey_time + " " + klien + (place ? " · " + place : "");
}

async function dueRows(dateKeys) {
  const [rows] = await pool().query(
    "SELECT s.id, s.agent_code, s.klien_nama, s.survey_date, s.survey_time, s.file_id, s.lokasi, l.nama AS lead_nama"
      + fromClause() + " WHERE s.status = 'terjadwal' AND s.survey_date IN (" + dateKeys.map(() => "?").join(", ") + ")"
      + " ORDER BY s.survey_date ASC, s.survey_time ASC, s.id ASC",
    dateKeys
  );
  let byId = {};
  if (rows.some((row) => row.file_id)) {
    try {
      (await listings.getListings()).forEach((item) => { byId[item.fileId] = item; });
    } catch (e) {
      byId = {};
    }
  }
  rows.forEach((row) => {
    const item = row.file_id ? byId[row.file_id] : null;
    row.survey_date = String(row.survey_date).slice(0, 10);
    row.place = item ? String(item.area || item.fileName || "") : "";
  });
  return rows;
}

function groupByAgent(rows) {
  const out = {};
  rows.forEach((row) => {
    const kode = String(row.agent_code || "").toUpperCase();
    (out[kode] = out[kode] || []).push(row);
  });
  return out;
}

function summaryBody(rows) {
  const lines = rows.slice(0, 4).map(surveyLine);
  if (rows.length > 4) lines.push("+" + (rows.length - 4) + " lagi");
  return lines.join("\n");
}

function allowed(agentMap, kode) {
  const agent = agentMap[kode];
  return !!agent && agents.isAgentActive(agent) && canUse(agent);
}

// Every 10 minutes from the cron. Each message goes once (claimRun).
async function handleReminderCron(now) {
  const current = now instanceof Date ? now : new Date();
  if (!extraDb.enabled()) return { ok: true, skipped: true, reason: "no_database" };
  const parts = dates.partsInTz(current);
  const today = dates.ymd(current);
  const tomorrow = addDays(today, 1);
  const rows = await dueRows([today, tomorrow]);
  const out = { ok: true, date: today, evening: 0, morning: 0, hourBefore: 0 };
  if (!rows.length) return Object.assign(out, { skipped: true, reason: "nothing_scheduled" });
  const agentMap = await agents.getAgentDataFromSheet();

  // 19:00: tomorrow's surveys. 07:00: today's.
  const summaries = [];
  if (parts.hour === 19) summaries.push(["survey-evening", tomorrow, "Survey besok", "evening"]);
  if (parts.hour === 7) summaries.push(["survey-morning", today, "Survey hari ini", "morning"]);
  for (const [job, day, title, counter] of summaries) {
    const byAgent = groupByAgent(rows.filter((row) => row.survey_date === day));
    for (const kode of Object.keys(byAgent)) {
      if (!allowed(agentMap, kode)) continue;
      if (!(await supportDb.claimRun(job, day + "|" + kode))) continue;
      const list = byAgent[kode];
      await push.notifyAgent(kode, {
        title: title + " (" + list.length + ")",
        body: summaryBody(list),
        url: "/jadwal"
      });
      out[counter]++;
    }
  }

  // 1 hour before each survey. The key has the time, so a survey moved to
  // another time is reminded again.
  const nowMs = current.getTime();
  for (const row of rows) {
    const minutes = (startEpoch(row.survey_date, row.survey_time) - nowMs) / 60000;
    if (!(minutes > 0 && minutes <= 60)) continue;
    const kode = String(row.agent_code || "").toUpperCase();
    if (!allowed(agentMap, kode)) continue;
    if (!(await supportDb.claimRun("survey-1h", row.id + "|" + row.survey_date + "|" + row.survey_time))) continue;
    await push.notifyAgent(kode, {
      title: "Survey jam " + row.survey_time,
      body: surveyLine(row).slice(row.survey_time.length + 1),
      url: "/jadwal#s" + row.id
    });
    out.hourBefore++;
  }
  return out;
}

// The agent's own surveys still to be held from one day to another, for
// Pengingat.
async function plannedFor(agent, fromDate, toDate) {
  if (!canUse(agent)) return [];
  const [rows] = await pool().query(
    "SELECT " + COLUMNS + fromClause() + " WHERE s.agent_code = ? AND s.status = 'terjadwal'"
      + " AND s.survey_date BETWEEN ? AND ? ORDER BY s.survey_date, s.survey_time, s.id",
    [codeOf(agent), fromDate, toDate]
  );
  const byId = await listingMap(rows);
  return rows.map((row) => rowToSurvey(row, byId));
}

module.exports = {
  STATUSES,
  canUse,
  plannedFor,
  list,
  searchListings,
  save,
  setStatus,
  remove,
  handleReminderCron,
  formatWhen
};
