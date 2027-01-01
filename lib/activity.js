"use strict";

const sheets = require("./sheets");
const access = require("./access");
const activityDb = require("./activityDb");
const activityExtra = require("./activityExtra");
const agents = require("./agents");
const attendance = require("./attendance");
const closingValues = require("./closingValues");
const dates = require("./dates");
const db = require("./db");
const leads = require("./leads");
const settings = require("./settings");
const { writeMutex } = require("./lock");

// MySQL keeps these rows consistent by itself (one row per agent per day,
// enforced by a unique key), so saves only wait for each other with the
// Sheets backend. A long import holding the lock no longer delays them.
function writeLock(fn) {
  return activityDb.enabled() ? fn() : writeMutex.run(fn);
}
const { SHEET_NAMES, SUPER_CODES } = require("./config");
const { partsInTz, ymd, monthMeta, toDateKey, parseDateInput } = dates;
const EXCLUDED_SCORE_NAMES = new Set(["peter", "cg", "samuel test account", "vivi"]);

function toCount(value) {
  const n = Math.floor(Number(value));
  if (!isFinite(n) || n < 0) return 0;
  return n;
}

function toSignedCount(value) {
  const n = Math.floor(Number(value));
  return isFinite(n) ? n : 0;
}

function isActivityFilled(row) {
  return toSignedCount(row && row[4]) !== 0
    || toSignedCount(row && row[5]) !== 0
    || toSignedCount(row && row[6]) !== 0
    || toSignedCount(row && row[7]) !== 0;
}

// A day's score. `rules` are its month's (settings.rulesFor). A score stored
// with the row (imported from the sheet) is only used for months that have no
// weights of their own from Pengaturan.
function dayScore(rules, row, listing, konten, posting, survey, closing) {
  const stored = Number(row[14]);
  if (!rules.own && row[14] !== "" && row[14] != null && isFinite(stored)) return stored;
  const w = rules.weights;
  return listing * w.listing + konten * w.konten + posting * w.posting + survey * w.survey + closing * w.closing;
}

function attendancePoints(row) {
  const points = Number(row[4]);
  return row[4] === "" || row[4] == null || !Number.isFinite(points) ? 100 : points;
}

function isExcludedScoreAgent(agentMap, kode, fallbackName) {
  const agent = agentMap[kode];
  const status = String((agent && agent.status) || "").trim().toLowerCase().replace(/\s+/g, "");
  if (status === "adminkantor" || String(kode || "").trim().toLowerCase() === "adminkantor") return true;
  return [agent && agent.nama, fallbackName].some((name) =>
    EXCLUDED_SCORE_NAMES.has(String(name || "").trim().toLowerCase())
  );
}

// rules.tiers: most konten first.
function postingTargetForKonten(rules, konten) {
  const n = toCount(konten);
  const tier = rules.tiers.find((item) => n >= item.konten);
  return tier ? tier.posting : rules.targets.posting;
}

function monthPassStatus(rules, totals) {
  const listing = toCount(totals && totals.listing);
  const konten = toCount(totals && totals.konten);
  const posting = toCount(totals && totals.posting);
  const closing = toCount(totals && totals.closing);
  const targetListing = rules.targets.listing;
  const targetPosting = postingTargetForKonten(rules, konten);
  const needListing = Math.max(0, targetListing - listing);
  const needPosting = Math.max(0, targetPosting - posting);
  const needClosing = Math.max(0, rules.targets.closing - closing);
  const passByQuota = needListing === 0 && needPosting === 0;
  const passByClosing = closing >= rules.targets.closing;
  return {
    passed: passByQuota || passByClosing,
    reason: passByClosing ? "closing" : (passByQuota ? "quota" : ""),
    listing,
    posting,
    closing,
    needListing,
    needPosting,
    needClosing,
    targetListing,
    targetPosting,
    targetClosing: rules.targets.closing
  };
}

async function getActivityValues(range) {
  if (activityDb.enabled()) return activityDb.getActivityRows(range);
  await sheets.ensureDailyActivitySheet();
  return sheets.getValues(SHEET_NAMES.DAILY_ACTIVITY, "A1:O");
}

function monthRange(monthMetas) {
  const first = monthMetas[0];
  const last = monthMetas[monthMetas.length - 1];
  const endYear = last.month === 12 ? last.year + 1 : last.year;
  const endMonth = last.month === 12 ? 1 : last.month + 1;
  const pad = (value) => value < 10 ? "0" + value : String(value);
  return {
    fromDate: first.year + "-" + pad(first.month) + "-01",
    toDateExclusive: endYear + "-" + pad(endMonth) + "-01"
  };
}

async function getActiveAgentsForClosing(agentCode) {
  await agents.requireClosingAccess(agentCode);
  return agents.listActiveAgents();
}

async function submitClosings(agentCode, payload) {
  payload = payload || {};
  return writeLock(async () => {
    const by = await agents.requireClosingAccess(agentCode);
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (items.length > 500) throw new Error("Maksimal 500 item closing per permintaan.");
    const agentMap = await agents.getAgentDataFromSheet();
    const merged = {};
    const withValue = [];
    items.forEach((item) => {
      const kode = String((item && item.kode) || "").toUpperCase().trim();
      if (!kode) return;
      if (!agentMap[kode]) throw new Error("Agen tidak ditemukan: " + kode);
      if (!agents.isAgentActive(agentMap[kode])) throw new Error("Agen nonaktif: " + kode);
      const tanggal = parseDateInput(item.tanggal || payload.tanggal);
      const dateKey = toDateKey(tanggal);
      const key = kode + "|" + dateKey;
      if (!merged[key]) merged[key] = { kode, tanggal, dateKey, jumlah: 0 };
      merged[key].jumlah += 1;
      const value = closingValues.readNew(by, item);
      if (value) withValue.push(Object.assign({ kode, dateKey }, value));
    });
    const keys = Object.keys(merged);
    if (!keys.length) throw new Error("Isi minimal satu agent closing.");

    const now = new Date().toISOString();
    const saved = [];

    if (activityDb.enabled()) {
      for (let k = 0; k < keys.length; k++) {
        const rec = merged[keys[k]];
        const agent = agentMap[rec.kode];
        saved.push({ kode: rec.kode, nama: agent.nama || rec.kode, jumlah: rec.jumlah, tanggal: rec.dateKey });
      }
      await activityDb.addClosings(saved.map((item) => ({
        kode: item.kode,
        nama: item.nama,
        jumlah: item.jumlah,
        dateKey: item.tanggal
      })), now, withValue.length ? (connection) => closingValues.insert(connection, by, withValue) : null);
      return { ok: true, saved };
    }

    const values = await getActivityValues();

    for (let k = 0; k < keys.length; k++) {
      const rec = merged[keys[k]];
      const agent = agentMap[rec.kode];
      const nama = agent.nama || rec.kode;
      const jumlah = rec.jumlah;
      const dateKey = rec.dateKey;
      let matchRow = -1;
      let emptyRow = -1;
      for (let i = 1; i < values.length; i++) {
        const rowKode = String(values[i][2] || "").toUpperCase().trim();
        if (rowKode === rec.kode && toDateKey(values[i][1]) === dateKey) {
          matchRow = i + 1;
          break;
        }
        if (!rowKode && emptyRow < 0) emptyRow = i + 1;
      }

      if (matchRow > 0) {
        const existingJumlah = toCount(values[matchRow - 1][8]);
        await sheets.updateValues(SHEET_NAMES.DAILY_ACTIVITY, "I" + matchRow, [[existingJumlah + jumlah]]);
      } else if (emptyRow > 0) {
        await sheets.updateValues(SHEET_NAMES.DAILY_ACTIVITY, "A" + emptyRow + ":I" + emptyRow, [[
          now, dateKey, rec.kode, nama, "", "", "", "", jumlah
        ]]);
        values[emptyRow - 1] = [now, dateKey, rec.kode, nama, "", "", "", "", jumlah];
      } else {
        await sheets.appendValues(SHEET_NAMES.DAILY_ACTIVITY, [[
          now, dateKey, rec.kode, nama, "", "", "", "", jumlah
        ]]);
      }
      saved.push({ kode: rec.kode, nama, jumlah, tanggal: dateKey });
    }

    if (!saved.length) throw new Error("Jumlah closing harus lebih dari 0.");
    return { ok: true, saved };
  });
}

async function submitDailyActivity(agentCode, payload) {
  payload = payload || {};
  return writeLock(async () => {
    const agent = await agents.requireAgent(agentCode);
    const tanggal = parseDateInput(payload.tanggal);
    const listing = toCount(payload.listing);
    const konten = toCount(payload.konten);
    const posting = toCount(payload.posting);
    const survey = toCount(payload.survey);
    const dateKey = toDateKey(tanggal);
    const kode = String(agent.kode || agentCode).toUpperCase().trim();
    const nama = agent.nama || kode;
    const now = new Date().toISOString();
    if (activityDb.enabled()) {
      const record = { timestamp: now, date: dateKey, kode, nama, listing, konten, posting, survey };
      if (!asksForLeads(agent)) return activityDb.submitDailyActivity(record);
      // Both are saved or neither: afterwards the day is closed.
      return db.withRetry(async (connection) => {
        if (await activityExtra.leadOn(dateKey, kode, connection)) return { ok: false, alreadyFilled: true, tanggal: dateKey };
        const result = await activityDb.submitDailyActivity(record, connection);
        if (result.ok) await activityExtra.saveLead(connection, dateKey, kode, toCount(payload.lead));
        return result;
      });
    }

    const values = await getActivityValues();
    let matchRow = -1;
    let emptyRow = -1;
    for (let i = 1; i < values.length; i++) {
      const rowKode = String(values[i][2] || "").toUpperCase().trim();
      if (rowKode === kode && toDateKey(values[i][1]) === dateKey) {
        matchRow = i + 1;
        break;
      }
      if (!rowKode && emptyRow < 0) emptyRow = i + 1;
    }

    const rowValues = [now, dateKey, kode, nama, listing, konten, posting, survey];

    if (matchRow > 0) {
      if (isActivityFilled(values[matchRow - 1])) {
        return { ok: false, alreadyFilled: true, tanggal: dateKey };
      }
      await sheets.updateValues(SHEET_NAMES.DAILY_ACTIVITY, "A" + matchRow, [[now]]);
      await sheets.updateValues(SHEET_NAMES.DAILY_ACTIVITY, "E" + matchRow + ":H" + matchRow, [[listing, konten, posting, survey]]);
      return { ok: true, updated: true, tanggal: dateKey };
    }

    if (emptyRow > 0) {
      await sheets.updateValues(SHEET_NAMES.DAILY_ACTIVITY, "A" + emptyRow + ":I" + emptyRow, [rowValues.concat([""])]);
      return { ok: true, updated: false, tanggal: dateKey };
    }

    await sheets.appendValues(SHEET_NAMES.DAILY_ACTIVITY, [rowValues.concat([""])]);
    return { ok: true, updated: false, tanggal: dateKey };
  });
}

// Aktivitas also asks for "Lead baru" when this agent has Target.
function asksForLeads(agent) {
  return activityExtra.enabled() && access.featuresFor(agent).target === true;
}

async function checkDailyActivityDate(agentCode, tanggal) {
  const agent = await agents.requireAgent(agentCode);
  const dateKey = toDateKey(parseDateInput(tanggal));
  const kode = String(agent.kode || agentCode).toUpperCase().trim();
  if (activityDb.enabled()) {
    const row = await activityDb.getActivityRow(dateKey, kode);
    const asks = asksForLeads(agent);
    const lead = asks ? await activityExtra.leadOn(dateKey, kode) : null;
    return {
      filled: isActivityFilled(row) || !!lead,
      hasClosing: toCount(row && row[8]) > 0,
      // How many leads were added on the Leads page that day: shown beside
      // the field, never filled in for the agent.
      leadTercatat: asks && access.featuresFor(agent).leads ? await leads.countMadeOn(kode, dateKey) : null,
      tanggal: dateKey
    };
  }
  const values = await getActivityValues();
  for (let i = 1; i < values.length; i++) {
    const rowKode = String(values[i][2] || "").toUpperCase().trim();
    if (rowKode === kode && toDateKey(values[i][1]) === dateKey) {
      return {
        filled: isActivityFilled(values[i]),
        hasClosing: toCount(values[i][8]) > 0,
        tanggal: dateKey
      };
    }
  }
  return { filled: false, hasClosing: false, tanggal: dateKey };
}

async function listAgentsMissingActivity(tanggal) {
  const agentMap = await agents.getAgentDataFromSheet();
  const values = await getActivityValues({ date: tanggal });
  const filled = new Set(await activityExtra.agentsWithLeads(tanggal));
  for (let i = 1; i < values.length; i++) {
    const row = values[i] || [];
    const kode = String(row[2] || "").toUpperCase().trim();
    if (kode && toDateKey(row[1]) === tanggal && isActivityFilled(row)) filled.add(kode);
  }
  return Object.keys(agentMap).filter((kode) =>
    agents.isAgentActive(agentMap[kode]) && !filled.has(kode)
  );
}

// Whether the monthly target is counted for this agent (Skor leaves out
// adminkantor and a few test names).
function isScoredAgent(agent) {
  return !isExcludedScoreAgent({ [agent.kode]: agent }, agent.kode);
}

function currentYearMonth() {
  const p = partsInTz(new Date());
  return { year: p.year, month: p.month };
}

// The last `count` months, oldest first; the current month is the last one.
function lastMonths(count) {
  const { year, month } = currentYearMonth();
  const metas = [];
  for (let back = count - 1; back >= 0; back--) {
    const index = year * 12 + (month - 1) - back;
    metas.push(monthMeta(Math.floor(index / 12), (index % 12) + 1));
  }
  return metas;
}

// Everything the monthly totals are made from.
async function loadScoreRows(monthMetas) {
  const range = activityDb.enabled() ? monthRange(monthMetas) : undefined;
  const [agentMap, activeAgents, values, attendanceValues, current, absences] = await Promise.all([
    agents.getAgentDataFromSheet(),
    agents.listActiveAgents(),
    getActivityValues(range),
    attendance.getAllRecords(range),
    settings.load(),
    attendance.getAbsences(monthRange(monthMetas))
  ]);
  return { agentMap, activeAgents, values, attendanceValues, settings: current, absences };
}

// Some days in a row (from and until included) for the weekly summary: the
// closings, and the active agents who filled in no Aktivitas at all (without
// HPSAM and HPELS, who get this summary).
function sumDays(source, from, until) {
  const filled = new Set();
  let closing = 0;
  source.values.slice(1).forEach((row) => {
    const kode = String((row && row[2]) || "").toUpperCase().trim();
    const dateKey = kode ? toDateKey(row[1]) : "";
    if (!dateKey || dateKey < from || dateKey > until || isExcludedScoreAgent(source.agentMap, kode, row[3])) return;
    closing += toSignedCount(row[8]);
    if (isActivityFilled(row)) filled.add(kode);
  });
  return {
    closing,
    idle: source.activeAgents.filter((agent) => !isExcludedScoreAgent(source.agentMap, agent.kode, agent.nama)
      && SUPER_CODES.indexOf(agent.kode) < 0 && !filled.has(agent.kode))
      .map((agent) => agent.nama)
  };
}

// Totals per month and agent, best score first (the Skor page and the
// dashboard). untilKey (YYYY-MM-DD) leaves out later days, to compare a month
// that is still running with the same days of the month before.
function sumMonths(source, monthMetas, untilKey) {
  const { agentMap, activeAgents, values, attendanceValues } = source;
  const allowed = {}, rules = {};
  monthMetas.forEach((m) => {
    allowed[m.monthKey] = true;
    rules[m.monthKey] = settings.rulesFor(source.settings, m.monthKey);
  });
  const byMonth = {};
  const totalsByMonth = {};
  monthMetas.forEach((m) => {
    byMonth[m.monthKey] = {};
    totalsByMonth[m.monthKey] = {
      listing: 0, konten: 0, posting: 0, survey: 0, closing: 0, absen: 0, skor: 0
    };
  });

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const kode = String(row[2] || "").toUpperCase().trim();
    if (!kode) continue;
    if (isExcludedScoreAgent(agentMap, kode, row[3])) continue;
    const dateKey = toDateKey(row[1]);
    const mk = dateKey ? dateKey.slice(0, 7) : "";
    if (!dateKey || !allowed[mk] || (untilKey && dateKey > untilKey)) continue;
    const listing = toSignedCount(row[4]);
    const konten = toSignedCount(row[5]);
    const posting = toSignedCount(row[6]);
    const survey = toSignedCount(row[7]);
    const closing = toSignedCount(row[8]);
    const skor = dayScore(rules[mk], row, listing, konten, posting, survey, closing);
    if (!byMonth[mk][kode]) {
      byMonth[mk][kode] = {
        kode,
        nama: String(row[3] || kode).trim() || kode,
        listing: 0, konten: 0, posting: 0, survey: 0, closing: 0, absen: 0, skor: 0
      };
    }
    const rec = byMonth[mk][kode];
    if (row[3]) rec.nama = String(row[3]).trim();
    rec.listing += listing;
    rec.konten += konten;
    rec.posting += posting;
    rec.survey += survey;
    rec.closing += closing;
    rec.skor += skor;
    const totals = totalsByMonth[mk];
    totals.listing += listing;
    totals.konten += konten;
    totals.posting += posting;
    totals.survey += survey;
    totals.closing += closing;
    totals.skor += skor;
  }

  const attendanceKeys = new Set();
  for (let i = 1; i < attendanceValues.length; i++) {
    const row = attendanceValues[i] || [];
    const kode = String(row[1] || "").toUpperCase().trim();
    if (kode && isExcludedScoreAgent(agentMap, kode, row[2])) continue;
    const dateKey = toDateKey(row[0]);
    const mk = dateKey ? dateKey.slice(0, 7) : "";
    if (!kode || !dateKey || !allowed[mk] || (untilKey && dateKey > untilKey)) continue;
    const attendanceKey = dateKey + "|" + kode;
    if (attendanceKeys.has(attendanceKey)) continue;
    attendanceKeys.add(attendanceKey);
    const points = attendancePoints(row);

    if (!byMonth[mk][kode]) {
      byMonth[mk][kode] = {
        kode,
        nama: String(row[2] || kode).trim() || kode,
        listing: 0, konten: 0, posting: 0, survey: 0, closing: 0, absen: 0, skor: 0
      };
    }
    const rec = byMonth[mk][kode];
    if (row[2]) rec.nama = String(row[2]).trim();
    rec.absen += 1;
    rec.skor += points;
    totalsByMonth[mk].absen += 1;
    totalsByMonth[mk].skor += points;
  }

  // Keep active agents visible on the score page even when they have no
  // activity or attendance record for a month yet.
  monthMetas.forEach((m) => {
    activeAgents.forEach((agent) => {
      if (isExcludedScoreAgent(agentMap, agent.kode, agent.nama)) return;
      if (byMonth[m.monthKey][agent.kode]) return;
      byMonth[m.monthKey][agent.kode] = {
        kode: agent.kode,
        nama: agent.nama || agent.kode,
        listing: 0, konten: 0, posting: 0, survey: 0, closing: 0, absen: 0, skor: 0
      };
    });
  });

  return monthMetas.map((m) => {
    const list = Object.keys(byMonth[m.monthKey]).map((k) => {
      const rec = byMonth[m.monthKey][k];
      rec.progress = monthPassStatus(rules[m.monthKey], rec);
      return rec;
    });
    list.sort((a, b) => {
      if (b.skor !== a.skor) return b.skor - a.skor;
      return String(a.nama).localeCompare(String(b.nama), "id");
    });
    return {
      bulan: m.bulan,
      monthKey: m.monthKey,
      agents: list,
      totals: totalsByMonth[m.monthKey]
    };
  });
}

async function getMonthlyAgentScores(agentCode) {
  await agents.requireAgent(agentCode);
  const monthMetas = lastMonths(2);
  return { months: sumMonths(await loadScoreRows(monthMetas), monthMetas) };
}

// The last day each agent filled in their activity: { kode: "YYYY-MM-DD" }.
// `source` (loadScoreRows) is only used with Sheets, where it holds every row.
async function lastFilledDays(source) {
  if (activityDb.enabled()) return activityDb.getLastFilledDays();
  const last = {};
  source.values.slice(1).forEach((row) => {
    const kode = String((row && row[2]) || "").toUpperCase().trim();
    const dateKey = kode && isActivityFilled(row) ? toDateKey(row[1]) : "";
    if (dateKey && !(last[kode] > dateKey)) last[kode] = dateKey;
  });
  return last;
}

function emptyTotals() {
  return { listing: 0, konten: 0, posting: 0, survey: 0, closing: 0, absen: 0, skor: 0 };
}

// An agent's own months: each day filled in, and totals counted like the Skor
// page (meeting attendance included). Every month since the app started, or
// only the last `count` for Pengingat. sameDays: the totals up to today's day
// of the month, so a month still running is compared with as many days of the
// others.
async function getAgentMonthHistory(agentCode, count) {
  const agent = await agents.requireAgent(agentCode);
  const today = ymd(new Date());
  const untilDay = Number(today.slice(8));
  const kode = String(agent.kode || agentCode).toUpperCase().trim();
  const monthMetas = count ? lastMonths(count) : dates.monthsSinceStart();
  const range = activityDb.enabled() ? Object.assign(monthRange(monthMetas), { agentCode: kode }) : undefined;
  const [values, attendanceValues, current, absences] = await Promise.all([
    getActivityValues(range),
    attendance.getAllRecords(range),
    settings.load(),
    attendance.getAbsences(Object.assign(monthRange(monthMetas), { agentCode: kode }))
  ]);
  const byMonth = {};
  monthMetas.forEach((m) => {
    byMonth[m.monthKey] = {
      monthKey: m.monthKey,
      bulan: m.bulan,
      daysInMonth: m.daysInMonth,
      filled: {},
      // { "YYYY-MM-DD": "hadir" | "izin" | "sakit" }
      meeting: {},
      totals: emptyTotals(),
      sameDays: emptyTotals()
    };
  });
  const add = (dateKey, numbers) => {
    const rec = byMonth[dateKey.slice(0, 7)];
    [rec.totals].concat(Number(dateKey.slice(8)) <= untilDay ? rec.sameDays : []).forEach((totals) => {
      Object.keys(numbers).forEach((name) => { totals[name] += numbers[name]; });
    });
  };

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const rowKode = String(row[2] || "").toUpperCase().trim();
    if (rowKode !== kode) continue;
    const dateKey = toDateKey(row[1]);
    const mk = dateKey ? dateKey.slice(0, 7) : "";
    if (!byMonth[mk]) continue;
    const listing = toSignedCount(row[4]);
    const konten = toSignedCount(row[5]);
    const posting = toSignedCount(row[6]);
    const survey = toSignedCount(row[7]);
    const closing = toSignedCount(row[8]);
    const skor = dayScore(settings.rulesFor(current, mk), row, listing, konten, posting, survey, closing);
    byMonth[mk].filled[dateKey] = { listing, konten, posting, survey, closing, skor };
    add(dateKey, { listing, konten, posting, survey, closing, skor });
  }

  const attended = new Set();
  for (let i = 1; i < attendanceValues.length; i++) {
    const row = attendanceValues[i] || [];
    if (String(row[1] || "").toUpperCase().trim() !== kode) continue;
    const dateKey = toDateKey(row[0]);
    if (!dateKey || !byMonth[dateKey.slice(0, 7)] || attended.has(dateKey)) continue;
    attended.add(dateKey);
    byMonth[dateKey.slice(0, 7)].meeting[dateKey] = "hadir";
    add(dateKey, { absen: 1, skor: attendancePoints(row) });
  }

  absences.forEach(({ date, jenis }) => {
    if (!attended.has(date)) byMonth[date.slice(0, 7)].meeting[date] = jenis;
  });

  const months = monthMetas.map((m) => {
    const rec = byMonth[m.monthKey];
    rec.progress = monthPassStatus(settings.rulesFor(current, m.monthKey), rec.totals);
    return rec;
  });

  return { nama: agent.nama || kode, kode, today, months };
}

module.exports = {
  getActiveAgentsForClosing,
  submitClosings,
  submitDailyActivity,
  checkDailyActivityDate,
  listAgentsMissingActivity,
  isScoredAgent,
  getMonthlyAgentScores,
  getAgentMonthHistory,
  lastMonths,
  loadScoreRows,
  sumMonths,
  sumDays,
  lastFilledDays
};
