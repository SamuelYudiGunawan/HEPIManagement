"use strict";

// Pengaturan (FEATURE_PENGATURAN): what HPSAM and HPELS can change without a
// new version of the app.
//
//   skor     the score weights and the monthly target. Saved per month
//            ("skor:2027-01"): a month uses the newest one from that month or
//            earlier, so the scores of months gone by never change.
//   meeting  the day, hours and points of the weekly meeting. One schedule,
//            in force as soon as it is saved; a check-in keeps the points it
//            was given.
//
// Until something is saved the values of lib/config.js apply. The switch only
// closes the page: what was saved stays in force.

const access = require("./access");
const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const { SCORE_WEIGHTS, MONTH_TARGETS, KONTEN_POSTING_TIERS, ATTENDANCE_POINTS } = require("./config");

const TABLE = extraDb.TABLES.settings.table;
const SKOR_PREFIX = "skor:";
const MEETING = "meeting";
// Other processes of the app see a change within this time.
const TTL_MS = 30 * 1000;
const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const WEIGHT_LABELS = { listing: "Listing", konten: "Konten", posting: "Posting", survey: "Survey", closing: "Closing" };
const TARGET_LABELS = { listing: "Listing", posting: "Posting", closing: "Closing" };
const MAX_WEIGHT = 10000;
const MAX_TARGET = 10000;
const MAX_TIERS = 5;

const DEFAULT_SKOR = { weights: SCORE_WEIGHTS, targets: MONTH_TARGETS, tiers: KONTEN_POSTING_TIERS };
const DEFAULT_MEETING = { hari: 3, mulai: "18:00", selesai: "22:30", poin: ATTENDANCE_POINTS };
const DEFAULTS = { skor: [], meeting: DEFAULT_MEETING, meetingRow: null };

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

// ---- reading ----

let cache = null;
let cachedAt = 0;
let loading = null;

async function read() {
  const [rows] = await extraDb.getPool().query("SELECT name, value, updated_by, updated_at FROM " + TABLE);
  const out = { skor: [], meeting: DEFAULT_MEETING, meetingRow: null };
  rows.forEach((row) => {
    const info = { by: String(row.updated_by || ""), at: db.fromDbDateTime(row.updated_at) };
    const name = String(row.name), value = JSON.parse(row.value);
    if (name === MEETING) {
      out.meeting = value;
      out.meetingRow = info;
    } else if (name.startsWith(SKOR_PREFIX)) {
      out.skor.push(Object.assign({ from: name.slice(SKOR_PREFIX.length) }, value, info));
    }
  });
  // Newest month first.
  out.skor.sort((a, b) => (a.from < b.from ? 1 : -1));
  return out;
}

// Every setting in force. When the table cannot be read the last known values
// are used; without any the error goes on, rather than showing wrong scores.
async function load() {
  if (!extraDb.enabled()) return DEFAULTS;
  if (cache && Date.now() - cachedAt < TTL_MS) return cache;
  if (!loading) {
    loading = read().then((value) => {
      cache = value;
      cachedAt = Date.now();
      return value;
    }).catch((err) => {
      if (cache) return cache;
      throw err;
    }).finally(() => { loading = null; });
  }
  return loading;
}

function forget() {
  cache = null;
  // A read that started before the change must not come back as the new value.
  loading = null;
}

// { weights, targets, tiers, own } for a month ("2027-01"). own: it comes from
// this page, not from lib/config.js.
function rulesFor(settings, monthKey) {
  const row = settings.skor.find((item) => item.from <= monthKey);
  return row ? { weights: row.weights, targets: row.targets, tiers: row.tiers, own: true } : Object.assign({ own: false }, DEFAULT_SKOR);
}

function minutes(time) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

// "Rabu pukul 18.00–22.30 WIB"
function meetingText(meeting) {
  return HARI[meeting.hari] + " pukul " + meeting.mulai.replace(":", ".") + "–" + meeting.selesai.replace(":", ".") + " WIB";
}

function isMeetingTime(meeting, parts) {
  const minute = parts.hour * 60 + parts.minute;
  return parts.weekday === WEEKDAYS[meeting.hari] && minute >= minutes(meeting.mulai) && minute <= minutes(meeting.selesai);
}

// ---- the page ----

async function requireUser(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (access.featuresFor(agent).pengaturan !== true) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  return String(agent.kode || "").toUpperCase().trim();
}

// This month and the next: a month gone by is closed.
function openMonths() {
  const p = dates.partsInTz(new Date());
  const next = p.month === 12 ? [p.year + 1, 1] : [p.year, p.month + 1];
  return [dates.monthMeta(p.year, p.month), dates.monthMeta(next[0], next[1])];
}

async function page(agentCode) {
  await requireUser(agentCode);
  forget();
  const settings = await load();
  return {
    months: openMonths().map((meta) => {
      const saved = settings.skor.find((item) => item.from === meta.monthKey);
      const rules = rulesFor(settings, meta.monthKey);
      return {
        key: meta.monthKey,
        label: meta.bulan,
        weights: rules.weights,
        targets: rules.targets,
        tiers: rules.tiers,
        saved: saved ? { by: saved.by, at: saved.at } : null
      };
    }),
    defaults: DEFAULT_SKOR,
    maxTiers: MAX_TIERS,
    meeting: Object.assign({ text: meetingText(settings.meeting), saved: settings.meetingRow }, settings.meeting),
    hari: HARI
  };
}

function readWhole(value, label, min, max) {
  const text = String(value == null ? "" : value).trim();
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < min || n > max) throw httpError(400, label + " harus angka " + min + "–" + max.toLocaleString("id-ID") + ".");
  return n;
}

function readRules(body) {
  const weights = {}, targets = {};
  Object.keys(WEIGHT_LABELS).forEach((key) => {
    weights[key] = readWhole((body.weights || {})[key], "Bobot " + WEIGHT_LABELS[key], 0, MAX_WEIGHT);
  });
  Object.keys(TARGET_LABELS).forEach((key) => {
    targets[key] = readWhole((body.targets || {})[key], "Target " + TARGET_LABELS[key], 1, MAX_TARGET);
  });
  const list = Array.isArray(body.tiers) ? body.tiers : [];
  if (list.length > MAX_TIERS) throw httpError(400, "Maksimal " + MAX_TIERS + " keringanan posting.");
  const tiers = list.map((tier) => ({
    konten: readWhole(tier && tier.konten, "Jumlah konten", 1, MAX_TARGET),
    posting: readWhole(tier && tier.posting, "Target posting", 1, MAX_TARGET)
  })).sort((a, b) => b.konten - a.konten);
  // The one with the most konten counts first, so it must also ask the least.
  tiers.forEach((tier, i) => {
    const less = i + 1 < tiers.length ? tiers[i + 1] : { konten: 0, posting: targets.posting };
    if (tier.konten === less.konten) throw httpError(400, "Ada dua keringanan dengan jumlah konten yang sama.");
    if (tier.posting >= less.posting) {
      throw httpError(400, "Target posting untuk " + tier.konten + " konten harus lebih kecil dari " + less.posting + ".");
    }
  });
  return { weights, targets, tiers };
}

async function write(name, value, kode) {
  await extraDb.getPool().query(
    "INSERT INTO " + TABLE + " (name, value, updated_by, updated_at) VALUES (?, ?, ?, ?)"
      + " ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)",
    [name, JSON.stringify(value), kode, db.nowDb()]
  );
  forget();
}

// body.hapus: next month follows this month again.
async function saveSkor(agentCode, body) {
  const kode = await requireUser(agentCode);
  body = body || {};
  const months = openMonths().map((meta) => meta.monthKey);
  const from = String(body.from || "");
  if (months.indexOf(from) < 0) throw httpError(400, "Pengaturan hanya bisa berlaku mulai bulan ini atau bulan depan.");
  if (body.hapus === true) {
    if (from !== months[1]) throw httpError(400, "Hanya pengaturan bulan depan yang bisa dibatalkan.");
    await extraDb.getPool().query("DELETE FROM " + TABLE + " WHERE name = ?", [SKOR_PREFIX + from]);
    forget();
  } else {
    await write(SKOR_PREFIX + from, readRules(body), kode);
  }
  return page(agentCode);
}

async function saveMeeting(agentCode, body) {
  const kode = await requireUser(agentCode);
  body = body || {};
  const hari = readWhole(body.hari, "Hari", 0, 6);
  const mulai = String(body.mulai || ""), selesai = String(body.selesai || "");
  if (!TIME_RE.test(mulai) || !TIME_RE.test(selesai)) throw httpError(400, "Isi jam mulai dan selesai.");
  if (minutes(selesai) <= minutes(mulai)) throw httpError(400, "Jam selesai harus setelah jam mulai.");
  await write(MEETING, { hari, mulai, selesai, poin: readWhole(body.poin, "Poin hadir", 0, MAX_WEIGHT) }, kode);
  return page(agentCode);
}

module.exports = { load, rulesFor, meetingText, isMeetingTime, page, saveSkor, saveMeeting, HARI };
