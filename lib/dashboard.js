"use strict";

// Dashboard Manajemen (HPSAM and HPELS): the office's last 12 months in
// numbers. Nothing is stored for it; everything is counted from what the app
// already keeps:
//
//   listings  Data Properti, and LOG SOLD / LOG HOT for when a listing was
//             marked. Those two only exist in Google Sheets, so they are read
//             at most every 10 minutes, and the page still works without them.
//   agents    the same totals as the Skor page (activity.sumMonths)
//   review    Form Listing and Revisi requests
//   leads     numbers per agent only, never a lead's name or phone number
//             (leads.countsPerAgent)
//   minggu    last week, Monday to Sunday (FEATURE_RINGKASAN); also sent as a
//             push on Monday morning (handleWeeklyCron)
//   permintaan  what buyers look for against the listings there are, per area
//             (FEATURE_PERMINTAAN, buyer.demandPerArea)
//
// Every month is sent at once: the trend needs them all, and changing the
// month on the page then needs no new request.

const access = require("./access");
const activity = require("./activity");
const agents = require("./agents");
const buyer = require("./buyer");
const dates = require("./dates");
const extraDb = require("./extraDb");
const leads = require("./leads");
const listings = require("./listings");
const push = require("./push");
const review = require("./review");
const sheets = require("./sheets");
const store = require("./propertyStore");
const supportDb = require("./supportDb");
const { SHEET_NAMES, SUPER_CODES, TZ } = require("./config");

const MONTHS = 12;
const DAY_MS = 24 * 3600 * 1000;
const HISTORY_MS = 10 * 60 * 1000;
// A failed read of the logs is tried again after this long, not on every visit.
const RETRY_MS = 60 * 1000;
// Google may be slow: after this long the page goes out without the logs,
// and the read finishes for the next visit.
const LOG_WAIT_MS = 8000;
// A rental cancelled within this time never really started (a wrong tap, or
// a tenant who backed out). A later cancel is a lease that ended.
const RENT_CANCELLED_MS = 30 * DAY_MS;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

async function requireUser(agentCode) {
  const agent = await agents.requireAgent(agentCode);
  if (!access.featuresFor(agent).dashboard) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  return agent;
}

function isYes(value) {
  return String(value || "").toUpperCase().trim() === "YA";
}

function isSewa(kategori) {
  return String(kategori || "").toLowerCase().trim() === "sewa";
}

// ---- months ----

// [start, end) of a month as epoch ms.
function monthSpan(meta) {
  const next = meta.month === 12 ? [meta.year + 1, 1] : [meta.year, meta.month + 1];
  return {
    start: dates.localTimeToEpoch(meta.year, meta.month, 1, 0, 0, TZ),
    end: dates.localTimeToEpoch(next[0], next[1], 1, 0, 0, TZ)
  };
}

function startOfDayMs(key) {
  const [year, month, day] = key.split("-").map(Number);
  return dates.localTimeToEpoch(year, month, day, 0, 0, TZ);
}

// The last whole week before `today`, Monday to Sunday.
function lastWeek(today) {
  const weekday = new Date(today + "T00:00:00Z").getUTCDay() || 7;
  const from = dates.addDays(today, -weekday - 6);
  return { from, until: dates.addDays(from, 6) };
}

// ---- when listings were marked (LOG SOLD, LOG HOT) ----

// { fileId: [{ at, on, sewa }] } in time order, or null when the sheet could
// not be read. A sheet that does not exist yet has no marks.
async function readMarks(sheetName, isOn, log) {
  let rows;
  try {
    rows = await sheets.getValues(sheetName, "A2:F");
  } catch (err) {
    if (/Unable to parse range/i.test(String(err && err.message))) return {};
    if (log && log.warn) log.warn({ err: err && err.message, sheet: sheetName }, "Dashboard could not read a log sheet");
    return null;
  }
  const byFile = {};
  rows.forEach((row) => {
    const at = dates.dateCreatedMs(row[0]);
    const fileId = String(row[3] || "").trim();
    const aksi = String(row[5] || "").toUpperCase().trim();
    if (!at || !fileId) return;
    (byFile[fileId] = byFile[fileId] || []).push({ at, on: isOn(aksi), sewa: /SEWA/.test(aksi) });
  });
  Object.keys(byFile).forEach((fileId) => byFile[fileId].sort((a, b) => a.at - b.at));
  return byFile;
}

// Every listing, including those of agents who left (Cari Listing hides
// them, but they were still added and sold that month).
async function readAllListings() {
  const values = await store.readRows();
  const header = (values[0] || []).map((h) => String(h).trim());
  const col = (name) => header.indexOf(name);
  const at = { id: col("file_id"), kategori: col("kategori"), sold: col("sold"), created: col("date_created") };
  const byId = {};
  values.slice(1).forEach((row) => {
    const fileId = String(row[at.id] || "").trim();
    if (!fileId) return;
    byId[fileId] = { sewa: isSewa(row[at.kategori]), sold: isYes(row[at.sold]), created: dates.dateCreatedMs(row[at.created]) };
  });
  return byId;
}

let history = { until: 0, value: { all: null, sold: null, hot: null } };
let historyLoad = null;

function loadHistory(log) {
  if (historyLoad) return historyLoad;
  historyLoad = Promise.all([
    readAllListings(),
    readMarks(SHEET_NAMES.LOG_SOLD, (aksi) => !aksi || aksi === "SOLD" || aksi === "TERSEWA", log),
    readMarks(SHEET_NAMES.LOG_HOT, (aksi) => aksi === "HOT", log)
  ]).then(([all, sold, hot]) => {
    // Older marks are better than none.
    const value = { all, sold: sold || history.value.sold, hot: hot || history.value.hot };
    history = { until: Date.now() + (sold && hot ? HISTORY_MS : RETRY_MS), value };
    return value;
  }).finally(() => { historyLoad = null; });
  return historyLoad;
}

async function getHistory(log) {
  if (history.value.all && Date.now() < history.until) return history.value;
  const load = loadHistory(log);
  let timer;
  const waited = new Promise((resolve) => { timer = setTimeout(() => resolve(null), LOG_WAIT_MS); });
  try {
    const value = await Promise.race([load, waited]);
    if (value) return value;
    load.catch(() => {});
    return { all: history.value.all || await readAllListings(), sold: history.value.sold, hot: history.value.hot };
  } finally {
    clearTimeout(timer);
  }
}

// ---- listings ----

// Whether a mark was on at time `at`. The last change before it says so;
// without one, the first change after it turned it on (or off). A listing
// without any change has always been as it is now.
function wasOn(marks, isOnNow, at) {
  if (!marks || !marks.length) return isOnNow;
  let before = null;
  for (const mark of marks) {
    if (mark.at >= at) return before ? before.on : !mark.on;
    before = mark;
  }
  return before.on;
}

// The SOLD and TERSEWA marks that count: a sale only while it stands (one
// cancelled later was no sale), a rental unless it was cancelled right away.
function deals(marksByFile, byId, now) {
  const out = [];
  Object.keys(marksByFile).forEach((fileId) => {
    const listing = byId[fileId];
    const marks = marksByFile[fileId];
    marks.forEach((mark, i) => {
      if (!mark.on) return;
      const next = marks[i + 1];
      const endedAt = next ? next.at : listing && !listing.sold ? now : Infinity;
      // SOLD on a Sewa listing is how rentals were marked before TERSEWA.
      const sewa = mark.sewa || !!(listing && listing.sewa);
      if (sewa ? endedAt - mark.at >= RENT_CANCELLED_MS : endedAt === Infinity) out.push({ at: mark.at, sewa });
    });
  });
  return out;
}

// "aktif" and "hot" are the listings on Cari Listing at the end of the month
// (now, for the current one); "baru", "sold" and "tersewa" happened in it.
function listingNumbers(visible, past, metas, sameUntil, now, week) {
  const byId = Object.assign({}, past.all);
  visible.forEach((x) => {
    byId[x.fileId] = { sewa: isSewa(x.kategori), sold: isYes(x.sold), created: x.dateCreated };
  });
  const added = Object.keys(byId).map((id) => byId[id]).filter((x) => x.created);
  const done = past.sold ? deals(past.sold, byId, now) : null;
  const count = (list, key, start, end) => list.filter((x) => x[key] >= start && x[key] < end).length;
  const flows = (start, end) => {
    const sales = done && done.filter((d) => !d.sewa);
    const rentals = done && done.filter((d) => d.sewa);
    return {
      baru: count(added, "created", start, end),
      baruSewa: count(added.filter((x) => x.sewa), "created", start, end),
      sold: sales && count(sales, "at", start, end),
      tersewa: rentals && count(rentals, "at", start, end)
    };
  };
  const months = metas.map((meta, i) => {
    const { start, end } = monthSpan(meta);
    const running = i === metas.length - 1;
    const out = flows(start, end);
    const active = running ? visible.filter((x) => !isYes(x.sold))
      : past.sold && visible.filter((x) => x.dateCreated < end && !wasOn(past.sold[x.fileId], isYes(x.sold), end));
    const hot = active && (running ? active.filter((x) => isYes(x.hot))
      : past.hot && active.filter((x) => wasOn(past.hot[x.fileId], isYes(x.hot), end)));
    out.aktif = active ? active.length : null;
    out.aktifSewa = active ? active.filter((x) => isSewa(x.kategori)).length : null;
    out.hot = hot ? hot.length : null;
    return out;
  });
  const before = metas[metas.length - 2];
  return {
    months,
    same: flows(monthSpan(before).start, sameUntil),
    baruMinggu: count(added, "created", startOfDayMs(week.from), startOfDayMs(dates.addDays(week.until, 1)))
  };
}

// ---- agents (the numbers of the Skor page) ----

// absent: { izin, sakit } from Koreksi.
function agentRow(rec, absent) {
  const p = rec.progress;
  const need = p.passed ? null : { listing: p.needListing, posting: p.needPosting, closing: p.needClosing };
  return {
    kode: rec.kode, nama: rec.nama, skor: rec.skor, listing: rec.listing, konten: rec.konten, posting: rec.posting,
    survey: rec.survey, closing: rec.closing, absen: rec.absen,
    izin: absent ? absent.izin : 0, sakit: absent ? absent.sakit : 0, lulus: p.passed, kurang: need
  };
}

// Evenings with at least one attendance; a holiday is not a missed meeting.
function meetingsPerMonth(attendanceValues) {
  const days = new Set(attendanceValues.slice(1).map((row) => dates.toDateKey(row && row[0])).filter(Boolean));
  const count = {};
  days.forEach((day) => { count[day.slice(0, 7)] = (count[day.slice(0, 7)] || 0) + 1; });
  return count;
}

// { "2026-12|KODE": { izin, sakit } }, without days the agent came after all.
function absentPerMonth(source) {
  const present = new Set(source.attendanceValues.slice(1).map((row) =>
    dates.toDateKey(row && row[0]) + "|" + String((row && row[1]) || "").toUpperCase().trim()));
  const out = {};
  source.absences.forEach(({ date, kode, jenis }) => {
    if (present.has(date + "|" + kode)) return;
    const key = date.slice(0, 7) + "|" + kode;
    out[key] = out[key] || { izin: 0, sakit: 0 };
    out[key][jenis]++;
  });
  return out;
}

async function agentNumbers(metas, sameDay, week) {
  const source = await activity.loadScoreRows(metas);
  const lastFilled = await activity.lastFilledDays(source);
  const meetings = meetingsPerMonth(source.attendanceValues);
  const absent = absentPerMonth(source);
  const passed = (month) => month.agents.filter((a) => a.progress.passed).length;
  const same = activity.sumMonths(source, [metas[metas.length - 2]], sameDay)[0];
  const active = {};
  source.activeAgents.forEach(({ kode }) => {
    if (activity.isScoredAgent(source.agentMap[kode])) active[kode] = lastFilled[kode] || "";
  });
  return {
    months: activity.sumMonths(source, metas).map((month) => ({
      agents: month.agents.map((rec) => agentRow(rec, absent[month.monthKey + "|" + rec.kode])),
      totals: month.totals,
      lulus: passed(month),
      meetings: meetings[month.monthKey] || 0
    })),
    same: { totals: same.totals, lulus: passed(same) },
    minggu: activity.sumDays(source, week.from, week.until),
    // Active agents and the last day they filled in Aktivitas ("" = never).
    lastFilled: active,
    names: Object.keys(source.agentMap).reduce((out, kode) => {
      out[kode] = source.agentMap[kode].nama || kode;
      return out;
    }, {})
  };
}

// ---- review ----

function requestNumbers(rows, isWaiting, metas, now) {
  const waiting = rows.filter((r) => isWaiting(r.status)).map((r) => dates.dateCreatedMs(r.dateUpdated || r.dateCreated)).filter(Boolean);
  const finished = rows.filter((r) => r.status === "selesai")
    .map((r) => ({ from: dates.dateCreatedMs(r.dateCreated), at: dates.dateCreatedMs(r.dateUpdated) }))
    .filter((r) => r.from && r.at >= r.from);
  return {
    waiting: rows.filter((r) => isWaiting(r.status)).length,
    // Waiting since it was sent, or since the agent last sent it again.
    oldestMinutes: waiting.length ? Math.round((now - Math.min.apply(null, waiting)) / 60000) : 0,
    atAgent: rows.filter((r) => r.status === "revisi").length,
    // Finished per month, and the average time from the first submission.
    months: metas.map((meta) => {
      const { start, end } = monthSpan(meta);
      const list = finished.filter((r) => r.at >= start && r.at < end);
      const total = list.reduce((sum, r) => sum + (r.at - r.from), 0);
      return { selesai: list.length, minutes: list.length ? Math.round(total / list.length / 60000) : null };
    })
  };
}

// ---- the page ----

async function page(agentCode, log) {
  const agent = await requireUser(agentCode);
  const now = Date.now();
  const today = dates.ymd(new Date(now), TZ);
  // One month more than is shown, to compare the oldest one with.
  const metas = activity.lastMonths(MONTHS + 1);
  const firstDay = metas[0].monthKey + "-01";
  // The current month is still running, so it is compared with the same days
  // of last month (31 March with 1-28 February).
  const sameDay = dates.addMonths(today, -1);
  const sameUntil = startOfDayMs(dates.addDays(sameDay, 1));
  const week = lastWeek(today);

  const [visible, past, people, requests, leadCounts] = await Promise.all([
    listings.getListings(),
    getHistory(log),
    agentNumbers(metas, sameDay, week),
    review.timings(new Date(monthSpan(metas[0]).start)),
    access.featuresFor(agent).leads ? leads.countsPerAgent(firstDay, sameDay) : null
  ]);

  const listing = listingNumbers(visible || [], past, metas, sameUntil, now, week);
  const demand = agents.featureVisible("permintaan", agent) && extraDb.enabled() ? await buyer.demandPerArea(visible || []) : null;
  return {
    today,
    sameDay,
    // Without LOG SOLD there are no SOLD/Tersewa numbers and no past stock.
    logs: { sold: !!past.sold, hot: !!past.hot },
    months: metas.map((meta, i) => Object.assign({ key: meta.monthKey, label: meta.bulan, listing: listing.months[i] }, people.months[i])),
    same: Object.assign({ listing: listing.same }, people.same),
    lastFilled: people.lastFilled,
    names: people.names,
    review: {
      form: requestNumbers(requests.forms, (status) => status !== "revisi" && status !== "selesai", metas, now),
      revisi: requestNumbers(requests.revisions, (status) => status === "pending", metas, now)
    },
    leads: leadCounts,
    minggu: agents.featureVisible("ringkasan", agent) ? Object.assign({ baru: listing.baruMinggu }, week, people.minggu) : null,
    permintaan: demand
  };
}

// ---- Monday 08:00: last week in one push ----

async function weekNumbers(week) {
  const [all, source, waiting] = await Promise.all([
    readAllListings(),
    activity.loadScoreRows(activity.lastMonths(2)),
    review.waitingCounts()
  ]);
  const start = startOfDayMs(week.from), end = startOfDayMs(dates.addDays(week.until, 1));
  const baru = Object.keys(all).filter((id) => all[id].created >= start && all[id].created < end).length;
  return Object.assign({ baru, antrean: waiting.forms + waiting.revisions }, activity.sumDays(source, week.from, week.until));
}

async function handleWeeklyCron(now) {
  const current = now instanceof Date ? now : new Date();
  const parts = dates.partsInTz(current);
  if (parts.weekday !== "Mon" || parts.hour !== 8) return { ok: true, skipped: true, reason: "outside_reminder_time" };
  const map = await agents.getAgentDataFromSheet();
  // It opens the Dashboard, so it is only for who has that.
  const codes = SUPER_CODES.filter((kode) => map[kode] && agents.isAgentActive(map[kode])
    && agents.featureVisible("ringkasan", map[kode]) && access.featuresFor(map[kode]).dashboard);
  if (!codes.length) return { ok: true, skipped: true, reason: "no_receiver" };
  const today = dates.ymd(current);
  if (!(await supportDb.claimRun("weekly-summary", today))) return { ok: true, skipped: true, reason: "already_sent" };
  let numbers;
  try {
    numbers = await weekNumbers(lastWeek(today));
  } catch (err) {
    await supportDb.releaseRun("weekly-summary", today);
    throw err;
  }
  await push.notifyAgents(codes, {
    title: "Ringkasan minggu lalu",
    body: numbers.baru + " listing baru, " + numbers.closing + " closing, " + numbers.antrean + " antrean review, "
      + numbers.idle.length + " agen tidak isi aktivitas",
    url: "/dashboard#minggu"
  });
  return { ok: true, date: today, notified: codes.length };
}

module.exports = { page, wasOn, deals, lastWeek, handleWeeklyCron };
