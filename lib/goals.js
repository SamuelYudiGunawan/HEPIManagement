"use strict";

// Target (FEATURE_TARGET): each agent's own goal for a year. The agent types
// one number, the total transaction value. It is locked at once and stays so
// until the year is over; only how it is spread over the months can change.
// The targets for leads, surveys, listings and closings may be changed for
// months that are not over yet.
//
// What was done comes from elsewhere and is never typed in here: listings,
// surveys and leads from Aktivitas, closings and their value from Closing.
//
// A goal is private. HPSAM and HPELS can unlock another agent's total (after a
// typing mistake) and see whether one is set, but not what it says.

const access = require("./access");
const activity = require("./activity");
const activityDb = require("./activityDb");
const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");
const math = require("./goalMath");
const push = require("./push");
const settings = require("./settings");
const { FEATURES } = require("./config");

const GOALS = extraDb.TABLES.goals.table;
const MONTHS = extraDb.TABLES.goalMonths.table;
const EXTRA = extraDb.TABLES.activityExtra.table;
const VALUES = extraDb.TABLES.closingValues.table;

const METRICS = ["nilai", "closing", "lead", "survey", "listing"];
const LABELS = { nilai: "Nilai transaksi", closing: "Closing", lead: "Lead", survey: "Survei", listing: "Listing baru" };
const MIN_TOTAL = 10000000;
const MAX_TOTAL = 10000000000000;
const MAX_COUNT = 100000;
const FIRST_YEAR = 2027;
// The next year's goal can be set from December on.
const NEXT_YEAR_FROM = 12;
// Used when the agent does not know and has too little history.
const GUESS = { rataNilai: 1000000000, surveiPerClosing: 10, surveiPer10Lead: 4 };
// An agent's own history only counts as an answer from this many closings.
const MIN_HISTORY = 3;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

async function requireUser(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (access.featuresFor(agent).target !== true) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  if (!activityDb.enabled()) throw httpError(409, "Target baru bisa dipakai setelah data Aktivitas disimpan di MySQL (ACTIVITY_STORAGE=mysql).");
  return Object.assign({}, agent, { kode: String(agent.kode || "").toUpperCase().trim() });
}

function clock() {
  const today = dates.ymd(new Date());
  return { today, year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) };
}

// The first month of a year that may still change: 13 when it is over.
function openFrom(tahun, now) {
  return tahun > now.year ? 1 : tahun < now.year ? 13 : now.month;
}

function canStart(tahun, now) {
  return tahun === now.year || (tahun === now.year + 1 && now.month >= NEXT_YEAR_FROM);
}

function readYear(value, now) {
  if (value == null || value === "") return now.year;
  const tahun = Number(value);
  if (!Number.isInteger(tahun) || tahun < FIRST_YEAR || tahun > now.year + 1) throw httpError(400, "Tahun tidak valid.");
  return tahun;
}

function readWhole(value, label, min, max) {
  const text = String(value == null ? "" : value).trim();
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < min || n > max) {
    throw httpError(400, label + " harus angka " + min.toLocaleString("id-ID") + "–" + max.toLocaleString("id-ID") + ".");
  }
  return n;
}

function parseProfile(text) {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" ? value : {};
  } catch (err) {
    return {};
  }
}

// With a connection inside a transaction the goal stays locked until it ends.
async function readGoal(kode, tahun, connection) {
  const conn = connection || extraDb.getPool();
  const [rows] = await conn.query(
    "SELECT total, mulai, locked_at, unlocked_by, profil FROM " + GOALS + " WHERE agent_code = ? AND tahun = ?" + (connection ? " FOR UPDATE" : ""),
    [kode, tahun]
  );
  if (!rows.length) return null;
  const [months] = await conn.query(
    "SELECT bulan, nilai, lead_target, survey_target, listing_target, closing_target FROM " + MONTHS + " WHERE agent_code = ? AND tahun = ? ORDER BY bulan",
    [kode, tahun]
  );
  const count = (value) => (value == null ? null : Number(value));
  return {
    total: Number(rows[0].total),
    mulai: Number(rows[0].mulai),
    terkunci: rows[0].locked_at != null,
    dibukaOleh: rows[0].locked_at == null ? String(rows[0].unlocked_by || "") : "",
    profil: parseProfile(rows[0].profil),
    months: months.map((row) => ({
      bulan: Number(row.bulan), nilai: Number(row.nilai), lead: count(row.lead_target), survey: count(row.survey_target),
      listing: count(row.listing_target), closing: count(row.closing_target)
    }))
  };
}

async function writeMonths(connection, kode, tahun, months) {
  await connection.query(
    "INSERT INTO " + MONTHS + " (agent_code, tahun, bulan, nilai, lead_target, survey_target, listing_target, closing_target) VALUES "
      + months.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ")
      + " ON DUPLICATE KEY UPDATE nilai = VALUES(nilai), lead_target = VALUES(lead_target), survey_target = VALUES(survey_target),"
      + " listing_target = VALUES(listing_target), closing_target = VALUES(closing_target)",
    [].concat(...months.map((m) => [kode, tahun, m.bulan, m.nilai, m.lead == null ? null : m.lead, m.survey == null ? null : m.survey,
      m.listing == null ? null : m.listing, m.closing == null ? null : m.closing]))
  );
}

// Changes an existing goal. fn(goal) returns its new months (and profil).
async function change(kode, tahun, fn) {
  await db.withRetry(async (connection) => {
    const goal = await readGoal(kode, tahun, connection);
    if (!goal) throw httpError(409, "Isi target setahun dulu.");
    const next = fn(goal);
    await writeMonths(connection, kode, tahun, next.months);
    await connection.query("UPDATE " + GOALS + " SET profil = ?, updated_at = ? WHERE agent_code = ? AND tahun = ?",
      [JSON.stringify(next.profil || goal.profil), db.nowDb(), kode, tahun]);
  });
}

// What was done per month: { 1: { nilai, closing, lead, survey, listing } }.
async function doneIn(kode, tahun) {
  const range = [kode, tahun + "-01-01", tahun + 1 + "-01-01"];
  const pool = extraDb.getPool();
  const [[days], [extra], [values]] = await Promise.all([
    pool.query("SELECT MONTH(activity_date) AS bulan, SUM(listing_count) AS listing, SUM(survey_count) AS survey, SUM(closing_count) AS closing"
      + " FROM hepi_daily_activity WHERE agent_code = ? AND activity_date >= ? AND activity_date < ? GROUP BY bulan", range),
    pool.query("SELECT MONTH(activity_date) AS bulan, SUM(lead_count) AS total FROM " + EXTRA
      + " WHERE agent_code = ? AND activity_date >= ? AND activity_date < ? GROUP BY bulan", range),
    pool.query("SELECT MONTH(closing_date) AS bulan, SUM(nilai) AS total, COUNT(*) AS n FROM " + VALUES
      + " WHERE agent_code = ? AND closing_date >= ? AND closing_date < ? GROUP BY bulan", range)
  ]);
  const done = {};
  for (let bulan = 1; bulan <= 12; bulan++) done[bulan] = { nilai: 0, closing: 0, lead: 0, survey: 0, listing: 0, bernilai: 0 };
  days.forEach((row) => ["listing", "survey", "closing"].forEach((key) => { done[row.bulan][key] = Number(row[key]) || 0; }));
  extra.forEach((row) => { done[row.bulan].lead = Number(row.total) || 0; });
  values.forEach((row) => { done[row.bulan].nilai = Number(row.total) || 0; done[row.bulan].bernilai = Number(row.n) || 0; });
  return done;
}

const sumBy = (list, pick) => list.reduce((total, item) => total + pick(item), 0);

// One month, quarter or year, with every measure.
function period(goal, done, tahun, now, key, label, list) {
  const months = goal.months.filter((m) => list.indexOf(m.bulan) >= 0);
  if (!months.length) return null;
  const metas = months.map((m) => dates.monthMeta(tahun, m.bulan));
  const from = metas[0].monthKey + "-01";
  const last = metas[metas.length - 1];
  const to = last.monthKey + "-" + last.daysInMonth;
  const items = {};
  METRICS.forEach((name) => {
    const set = months.filter((m) => m[name] != null);
    const target = set.length ? sumBy(set, (m) => m[name]) : null;
    const item = math.progress({ target, realisasi: sumBy(months, (m) => done[m.bulan][name]), from, to, today: now.today });
    // Where the agent should be by today: whole months gone by, and the part
    // of this month that has passed.
    const due = sumBy(set, (m) => {
      const start = dates.monthMeta(tahun, m.bulan);
      if (start.monthKey < now.today.slice(0, 7)) return m[name];
      return start.monthKey > now.today.slice(0, 7) ? 0 : m[name] * Number(now.today.slice(8)) / start.daysInMonth;
    });
    item.status = target == null ? "kosong" : item.tercapai ? "tercapai" : now.today < from ? "nanti" : now.today > to ? "lewat"
      : item.realisasi >= Math.floor(due) ? "jalur" : "tertinggal";
    items[name] = item;
  });
  return { key, label, from, to, bisaUbah: months.some((m) => m.bulan >= openFrom(tahun, now)), items };
}

function periodsOf(goal, done, tahun, now) {
  const all = goal.months.map((m) => m.bulan);
  return {
    bulan: all.map((bulan) => period(goal, done, tahun, now, bulan, dates.monthMeta(tahun, bulan).bulan, [bulan])),
    kuartal: [1, 2, 3, 4].map((q) => period(goal, done, tahun, now, q, "Q" + q + " " + tahun, [q * 3 - 2, q * 3 - 1, q * 3])).filter(Boolean),
    tahun: [period(goal, done, tahun, now, tahun, String(tahun), all)]
  };
}

function median(values) {
  const list = values.slice().sort((a, b) => a - b);
  return list.length ? list[Math.floor((list.length - 1) / 2)] : 0;
}

// A starting answer for each question, with where it comes from: the agent's
// own numbers where there are enough, otherwise a plain guess.
async function suggest(agent) {
  const kode = agent.kode;
  const pool = extraDb.getPool();
  const [[[past]], [[values]], all, current] = await Promise.all([
    pool.query("SELECT SUM(survey_count) AS survey, SUM(closing_count) AS closing FROM hepi_daily_activity WHERE agent_code = ?", [kode]),
    pool.query("SELECT AVG(nilai) AS rata, COUNT(*) AS n FROM " + VALUES + " WHERE agent_code = ?", [kode]),
    listings.getListings().catch(() => []),
    settings.load()
  ]);
  const jual = (list) => list.filter((x) => x.harga > 0 && String(x.kategori || "").toLowerCase() === "jual").map((x) => x.harga);
  const own = jual(all.filter((x) => String(x.kodeAgen || "").toUpperCase() === kode));
  const office = jual(all);
  const round = (n) => Math.max(1000000, Math.round(n / 10000000) * 10000000);
  const survey = Number(past.survey) || 0, closing = Number(past.closing) || 0;
  return {
    rataNilai: Number(values.n) >= MIN_HISTORY ? { nilai: round(Number(values.rata)), dari: "rata-rata closing kamu" }
      : own.length ? { nilai: round(median(own)), dari: "harga tengah listing Jual kamu" }
        : office.length ? { nilai: round(median(office)), dari: "harga tengah listing Jual kantor" }
          : { nilai: GUESS.rataNilai, dari: "perkiraan umum" },
    surveiPerClosing: closing >= MIN_HISTORY && survey >= closing
      ? { nilai: Math.min(200, Math.round(survey / closing)), dari: "Aktivitas kamu selama ini" }
      : { nilai: GUESS.surveiPerClosing, dari: "perkiraan umum" },
    surveiPer10Lead: { nilai: GUESS.surveiPer10Lead, dari: "perkiraan umum" },
    listingPerBulan: { nilai: settings.rulesFor(current, dates.ymd(new Date()).slice(0, 7)).targets.listing, dari: "target bulanan kantor" }
  };
}

// For HPSAM and HPELS: who has a goal, and nothing about what it is.
async function lockStates(tahun) {
  const [[rows], map] = await Promise.all([
    extraDb.getPool().query("SELECT agent_code, locked_at FROM " + GOALS + " WHERE tahun = ?", [tahun]),
    agents.getAgentDataFromSheet()
  ]);
  const states = {};
  rows.forEach((row) => { states[String(row.agent_code).toUpperCase().trim()] = row.locked_at == null ? "terbuka" : "terkunci"; });
  return Object.keys(map)
    .filter((kode) => agents.isAgentActive(map[kode]) && activity.isScoredAgent(map[kode]) && access.featuresFor(map[kode]).target === true)
    .map((kode) => ({ kode, nama: String(map[kode].nama || kode), status: states[kode] || "belum" }))
    .sort((a, b) => a.nama.localeCompare(b.nama, "id"));
}

async function page(agentCode, body) {
  const agent = await requireUser(agentCode);
  const now = clock();
  const tahun = readYear(body && body.tahun, now);
  const [goal, [years]] = await Promise.all([
    readGoal(agent.kode, tahun),
    extraDb.getPool().query("SELECT tahun FROM " + GOALS + " WHERE agent_code = ?", [agent.kode])
  ]);
  const list = new Set(years.map((row) => Number(row.tahun)).concat([now.year], canStart(now.year + 1, now) ? [now.year + 1] : []));
  const result = {
    tahun,
    tahunList: Array.from(list).sort(),
    today: now.today,
    bulanIni: now.month,
    bisaMulai: canStart(tahun, now),
    nilaiAktif: FEATURES.closingNilai !== "off",
    goal: null,
    periode: null,
    coach: access.featuresFor(agent).coach === true,
    agen: agents.isSuper(agent) ? await lockStates(tahun) : null
  };
  if (!goal) return result;
  const done = await doneIn(agent.kode, tahun);
  result.goal = {
    total: goal.total, mulai: goal.mulai, terkunci: goal.terkunci, dibukaOleh: goal.dibukaOleh,
    jawaban: goal.profil.hitung || null,
    lengkap: goal.months.filter((m) => m.bulan >= openFrom(tahun, now)).every((m) => math.COUNTS.every((key) => m[key] != null))
  };
  result.periode = periodsOf(goal, done, tahun, now);
  result.closingTanpaNilai = Math.max(0, sumBy(goal.months, (m) => done[m.bulan].closing - done[m.bulan].bernilai));
  result.saran = openFrom(tahun, now) <= 12 ? await suggest(agent) : null;
  return result;
}

// Sets the year's total and locks it. On a goal that was unlocked the months
// keep their shares of the new total.
async function lock(agentCode, body) {
  const agent = await requireUser(agentCode);
  const now = clock();
  body = body || {};
  const tahun = readYear(body.tahun, now);
  if (!canStart(tahun, now)) throw httpError(400, tahun > now.year ? "Target " + tahun + " baru bisa diisi mulai Desember." : "Tahun ini sudah lewat.");
  const total = readWhole(body.total, "Total setahun (rupiah)", MIN_TOTAL, MAX_TOTAL);
  await db.withRetry(async (connection) => {
    const goal = await readGoal(agent.kode, tahun, connection);
    const at = db.nowDb();
    if (goal) {
      if (goal.terkunci) throw httpError(409, "Total setahun sudah dikunci. Kalau salah ketik, minta HPSAM atau HPELS membuka kuncinya.");
      const parts = math.splitWhole(total, goal.months.map((m) => m.nilai));
      await writeMonths(connection, agent.kode, tahun, goal.months.map((m, i) => Object.assign({}, m, { nilai: parts[i] })));
      await connection.query("UPDATE " + GOALS + " SET total = ?, locked_at = ?, updated_at = ? WHERE agent_code = ? AND tahun = ?",
        [total, at, at, agent.kode, tahun]);
      return;
    }
    const mulai = body.mulai == null ? 1 : readWhole(body.mulai, "Bulan mulai", 1, tahun > now.year ? 1 : now.month);
    const list = [];
    for (let bulan = mulai; bulan <= 12; bulan++) list.push(bulan);
    const parts = math.splitWhole(total, list.map(() => 1));
    await connection.query("INSERT INTO " + GOALS + " (agent_code, tahun, total, mulai, locked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [agent.kode, tahun, total, mulai, at, at, at]);
    await writeMonths(connection, agent.kode, tahun, list.map((bulan, i) => ({ bulan, nilai: parts[i] })));
  });
  return page(agentCode, { tahun });
}

function monthsOf(jenis, ke) {
  const n = Number(ke);
  if (jenis === "bulan" && Number.isInteger(n) && n >= 1 && n <= 12) return [n];
  if (jenis === "kuartal" && Number.isInteger(n) && n >= 1 && n <= 4) return [n * 3 - 2, n * 3 - 1, n * 3];
  if (jenis === "tahun") return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  throw httpError(400, "Periode tidak valid.");
}

// body: { tahun, jenis, ke, nilai?, lead?, survey?, listing?, closing? }. Only
// what is sent is changed.
async function edit(agentCode, body) {
  const agent = await requireUser(agentCode);
  const now = clock();
  body = body || {};
  const tahun = readYear(body.tahun, now);
  const list = monthsOf(body.jenis, body.ke);
  const wanted = {};
  if (body.nilai != null) {
    if (body.jenis === "tahun") throw httpError(400, "Total setahun sudah dikunci.");
    wanted.nilai = readWhole(body.nilai, LABELS.nilai, 0, MAX_TOTAL);
  }
  math.COUNTS.forEach((key) => { if (body[key] != null) wanted[key] = readWhole(body[key], LABELS[key], 0, MAX_COUNT); });
  if (!Object.keys(wanted).length) throw httpError(400, "Tidak ada yang berubah.");
  const first = openFrom(tahun, now);
  await change(agent.kode, tahun, (goal) => {
    let months = goal.months;
    if (wanted.nilai != null) months = math.moveNilai(months, list, wanted.nilai, first);
    math.COUNTS.forEach((key) => { if (wanted[key] != null) months = math.spreadCount(months, key, list, wanted[key], first); });
    return { months };
  });
  return page(agentCode, { tahun });
}

function readAnswers(body) {
  return {
    rataNilai: readWhole(body.rataNilai, "Rata-rata nilai per closing", 1000000, 1000000000000),
    surveiPerClosing: readWhole(body.surveiPerClosing, "Survei per closing", 1, 200),
    surveiPer10Lead: readWhole(body.surveiPer10Lead, "Survei dari 10 lead", 1, 10),
    listingPerBulan: readWhole(body.listingPerBulan, "Listing baru per bulan", 0, 1000)
  };
}

// The other targets worked out from a few answers. Only shown, unless
// body.simpan; `profil` adds to what is remembered (Coach AI).
async function calculate(agentCode, body, profil) {
  const agent = await requireUser(agentCode);
  const now = clock();
  body = body || {};
  const tahun = readYear(body.tahun, now);
  const answers = readAnswers(body);
  const first = openFrom(tahun, now);
  if (first > 12) throw httpError(400, "Tahun ini sudah lewat.");
  if (body.simpan === true) {
    await change(agent.kode, tahun, (goal) => ({
      months: math.derive(goal.months, answers, first),
      profil: Object.assign({}, goal.profil, { hitung: answers }, profil)
    }));
    return page(agentCode, { tahun });
  }
  const goal = await readGoal(agent.kode, tahun);
  if (!goal) throw httpError(409, "Isi target setahun dulu.");
  const months = math.derive(goal.months, answers, first).filter((m) => m.bulan >= first);
  const usulan = { bulan: months.length };
  math.COUNTS.forEach((key) => { usulan[key] = sumBy(months, (m) => m[key]); });
  return { tahun, usulan };
}

async function unlock(agentCode, body) {
  const by = await requireUser(agentCode);
  if (!agents.isSuper(by)) throw httpError(403, "Hanya HPSAM dan HPELS yang bisa membuka kunci.");
  const now = clock();
  body = body || {};
  const tahun = readYear(body.tahun, now);
  const kode = String(body.kode || "").toUpperCase().trim();
  const at = db.nowDb();
  const [result] = await extraDb.getPool().query(
    "UPDATE " + GOALS + " SET locked_at = NULL, unlocked_by = ?, unlocked_at = ?, updated_at = ? WHERE agent_code = ? AND tahun = ? AND locked_at IS NOT NULL",
    [by.kode, at, at, kode, tahun]
  );
  if (!result.affectedRows) throw httpError(409, "Target agen ini tidak sedang terkunci.");
  if (kode !== by.kode) {
    await push.notifyAgent(kode, { title: "Kunci target " + tahun + " dibuka", body: "Periksa total setahun, lalu kunci lagi.", url: "/target" });
  }
  return page(agentCode, { tahun });
}

// ---- for Coach AI ----

// The answers kept with the goal. fn(profil) returns the new ones.
async function updateProfile(agentCode, tahun, fn) {
  const agent = await requireUser(agentCode);
  await change(agent.kode, tahun, (goal) => ({ months: goal.months, profil: fn(Object.assign({}, goal.profil)) }));
}

// This year's numbers and answers; null without a goal.
async function overview(agentCode) {
  const agent = await requireUser(agentCode);
  const now = clock();
  const goal = await readGoal(agent.kode, now.year);
  if (!goal) return null;
  const periode = periodsOf(goal, await doneIn(agent.kode, now.year), now.year, now);
  const quarter = Math.ceil(now.month / 3);
  return {
    tahun: now.year, today: now.today, profil: goal.profil, nilaiAktif: FEATURES.closingNilai !== "off",
    bulan: periode.bulan.find((p) => p.key === now.month) || null,
    kuartal: periode.kuartal.find((p) => p.key === quarter) || null,
    setahun: periode.tahun[0]
  };
}

module.exports = { METRICS, LABELS, page, lock, edit, calculate, unlock, suggest, requireUser, updateProfile, overview };
