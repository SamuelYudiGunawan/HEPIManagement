"use strict";

const { TZ, APP_START_MONTH } = require("./config");

const BULAN = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];

// Creating an Intl.DateTimeFormat is far slower than using one, and pages
// convert thousands of dates per request (for example every listing's
// date_created), so one formatter per time zone is kept and reused.
const tzFormatters = new Map();

function tzFormatter(tz) {
  const zone = tz || TZ;
  let fmt = tzFormatters.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23"
    });
    tzFormatters.set(zone, fmt);
  }
  return fmt;
}

function partsInTz(date, tz) {
  const fmt = tzFormatter(tz);
  const map = {};
  fmt.formatToParts(date).forEach((p) => { map[p.type] = p.value; });
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    weekday: map.weekday
  };
}

function ymd(date, tz) {
  const p = partsInTz(date instanceof Date ? date : new Date(), tz);
  const mm = p.month < 10 ? "0" + p.month : String(p.month);
  const dd = p.day < 10 ? "0" + p.day : String(p.day);
  return p.year + "-" + mm + "-" + dd;
}

function currentBulanTahunFolderName() {
  const p = partsInTz(new Date());
  return bulanTahunFolderName(p.year, p.month);
}

function bulanTahunFolderName(year, month) {
  const normalizedYear = Number(year);
  const normalizedMonth = Number(month);
  if (!Number.isInteger(normalizedYear) || normalizedYear < 1 || normalizedYear > 9999
    || !Number.isInteger(normalizedMonth) || normalizedMonth < 1 || normalizedMonth > 12) {
    throw new Error("Bulan dan tahun folder tidak valid.");
  }
  return BULAN[normalizedMonth - 1] + " " + normalizedYear;
}

function formatBulanTahunForFrontend(value) {
  if (!value) return "";
  if (Object.prototype.toString.call(value) === "[object Date]" && !isNaN(value)) {
    return BULAN[value.getMonth()] + " " + value.getFullYear();
  }
  if (typeof value === "number" && isFinite(value) && value > 1e12) {
    return ymd(new Date(value));
  }
  if (typeof value === "number" && isFinite(value) && value > 1e12) {
    const d = new Date(value);
    if (!isNaN(d)) return ymd(d);
  }
  if (typeof value === "number" && isFinite(value) && value > 20000) {
    const ms = (value - 25569) * 86400 * 1000;
    const d = new Date(ms);
    if (!isNaN(d)) return BULAN[d.getUTCMonth()] + " " + d.getUTCFullYear();
  }
  return String(value);
}

function toDateKey(value, tz) {
  if (Object.prototype.toString.call(value) === "[object Date]" && !isNaN(value.getTime())) {
    return ymd(value, tz);
  }
  if (typeof value === "number" && isFinite(value) && value > 1e12) {
    const d = new Date(value);
    if (!isNaN(d)) return ymd(d, tz);
  }
  if (typeof value === "number" && isFinite(value) && value > 20000) {
    const ms = (value - 25569) * 86400 * 1000;
    const d = new Date(ms);
    if (!isNaN(d)) return ymd(d, tz);
  }
  const s = String(value || "").trim();
  const isoDate = s.match(/^(\d{4}-\d{2}-\d{2})(.*)$/);
  if (isoDate) {
    // Date-only and timezone-free values are calendar dates/wall times.
    // Convert absolute timestamps (Z or an offset) when a timezone is given.
    if (!isoDate[2] || !tz || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) return isoDate[1];
    const absoluteDate = new Date(s);
    if (!isNaN(absoluteDate.getTime())) return ymd(absoluteDate, tz);
  }
  // Ambiguous slash dates from Sheets are treated as M/D/YYYY, matching the
  // observed sheet format (for example, 11/9/2026 means November 9). When the
  // first component cannot be a month, accept D/M/YYYY instead.
  if (/^\d{1,2}[\/-]\d{1,2}[\/-]\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.test(s)) {
    const timestamp = dateCreatedMs(s);
    if (timestamp) return ymd(new Date(timestamp), tz);
  }
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) return ymd(parsed, tz);
  return s;
}

function parseDateInput(yyyyMmDd) {
  const m = String(yyyyMmDd || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error("Tanggal tidak valid.");
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(year, month - 1, day, 12, 0, 0);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    throw new Error("Tanggal tidak valid.");
  }
  return dt;
}

// Calendar arithmetic on "YYYY-MM-DD" keys; no time zone involved.
function addDays(key, days) {
  const d = new Date(key + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// The same day some months later (or earlier): 31 August + 6 months is the
// last day of February.
function addMonths(key, months) {
  const [year, month, day] = key.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, lastDay));
  return first.toISOString().slice(0, 10);
}

// "2026-12-23" -> "23 Desember 2026"
function longDay(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ""));
  return m ? Number(m[3]) + " " + BULAN[Number(m[2]) - 1] + " " + m[1] : String(key || "");
}

function dateCreatedMs(value) {
  if (!value) return 0;
  if (Object.prototype.toString.call(value) === "[object Date]" && !isNaN(value)) return value.getTime();
  if (typeof value === "number" && isFinite(value)) {
    if (value > 1e12) return value;
    if (value > 20000) return (value - 25569) * 86400 * 1000;
  }
  const raw = String(value).trim();
  // Sheets can return a numeric serial as text depending on the API/value
  // render mode. Treat it the same as a numeric serial.
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const numeric = Number(raw);
    if (numeric > 1e12) return numeric;
    if (numeric > 20000) return (numeric - 25569) * 86400 * 1000;
  }
  const localDate = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (localDate) {
    const first = Number(localDate[1]);
    const second = Number(localDate[2]);
    const month = first > 12 ? second : first;
    const day = first > 12 ? first : second;
    const year = Number(localDate[3]);
    const hour = Number(localDate[4] || 0);
    const minute = Number(localDate[5] || 0);
    const seconds = Number(localDate[6] || 0);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || seconds > 59) return 0;
    const normalized = new Date(Date.UTC(year, month - 1, day, hour, minute, seconds));
    if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() !== month - 1 || normalized.getUTCDate() !== day) return 0;
    return localTimeToEpoch(year, month, day, hour, minute, TZ) + seconds * 1000;
  }
  const d = new Date(raw);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}

// Converts a local wall-clock time (in `tz`) to a UTC epoch ms, without a
// timezone-database dependency. Works for both fixed-offset zones (e.g.
// Asia/Jakarta) and DST zones — it converges in at most 2 correction passes
// since offsets never shift by more than a day between guesses.
function localTimeToEpoch(year, month, day, hour, minute, tz) {
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 2; i++) {
    const p = partsInTz(new Date(guess), tz);
    const wantDate = Date.UTC(year, month - 1, day);
    const gotDate = Date.UTC(p.year, p.month - 1, p.day);
    const diffMinutes = (hour * 60 + minute) - (p.hour * 60 + p.minute) + Math.round((wantDate - gotDate) / 60000);
    guess += diffMinutes * 60000;
  }
  return guess;
}

// The next time `hour:minute` (local, in `tz`) occurs at or after `fromMs`.
function nextDailyBoundary(fromMs, hour, minute, tz) {
  const p = partsInTz(new Date(fromMs), tz);
  let boundary = localTimeToEpoch(p.year, p.month, p.day, hour, minute, tz);
  if (boundary <= fromMs) {
    const nextDayParts = partsInTz(new Date(boundary + 24 * 3600 * 1000), tz);
    boundary = localTimeToEpoch(nextDayParts.year, nextDayParts.month, nextDayParts.day, hour, minute, tz);
  }
  return boundary;
}

function monthMeta(year, month) {
  const daysInMonth = new Date(year, month, 0).getDate();
  const monthKey = year + "-" + (month < 10 ? "0" : "") + month;
  const labelDate = new Date(year, month - 1, 15, 12, 0, 0);
  return {
    year,
    month,
    monthKey,
    bulan: formatBulanTahunForFrontend(labelDate),
    daysInMonth
  };
}

// Every month from the app's first one up to the current one, oldest first.
function monthsSinceStart() {
  const now = partsInTz(new Date());
  const last = now.year * 12 + now.month - 1;
  const [year, month] = APP_START_MONTH.split("-").map(Number);
  const metas = [];
  for (let i = Math.min(year * 12 + month - 1, last); i <= last; i++) metas.push(monthMeta(Math.floor(i / 12), (i % 12) + 1));
  return metas;
}

module.exports = {
  BULAN,
  partsInTz,
  ymd,
  currentBulanTahunFolderName,
  bulanTahunFolderName,
  formatBulanTahunForFrontend,
  toDateKey,
  parseDateInput,
  addDays,
  addMonths,
  longDay,
  dateCreatedMs,
  monthMeta,
  monthsSinceStart,
  localTimeToEpoch,
  nextDailyBoundary
};
