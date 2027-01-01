"use strict";

// Every AI feature runs through here: one limit per agent for all of them
// together (AI_DAILY_LIMIT, 0 = none), and one record of how much is used and
// what it is estimated to cost, per day, agent and feature. Counts only, never
// a question or an answer. HPSAM and HPELS see it on Coach AI, and get a push
// when the balance at Anthropic has run out.

const agents = require("./agents");
const { isLimit } = require("./aiErrors");
const { SUPER_CODES } = require("./config");
const dates = require("./dates");
const extraDb = require("./extraDb");
const push = require("./push");
const supportDb = require("./supportDb");

const USAGE = extraDb.TABLES.aiUsage.table;
const FEATURES = {
  coach: "Coach AI",
  leads: "Tanya Leads",
  filter: "Isi Filter",
  tempel: "Isi dari Teks (Leads, Jadwal)",
  listing: "Rapikan Listing",
  revisi: "Cek Revisi",
  ringkasan: "Ringkasan Dashboard"
};
const REPORT_DAYS = 30;
const COLUMNS = ["jumlah", "cadangan", "gagal", "token_masuk", "token_keluar", "biaya"];

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function dailyLimit() {
  return Math.max(0, Math.floor(Number(process.env.AI_DAILY_LIMIT) || 0));
}

async function checkLimit(kode) {
  const limit = dailyLimit();
  if (!limit) return;
  const [rows] = await extraDb.getPool().query(
    "SELECT SUM(jumlah) AS n FROM " + USAGE + " WHERE usage_date = ? AND agent_code = ?", [dates.ymd(new Date()), kode]
  );
  if (Number(rows[0] && rows[0].n) >= limit) {
    throw httpError(429, "Batas " + limit + " pemakaian AI per hari sudah tercapai. Lanjut lagi besok.");
  }
}

async function add(kode, fitur, numbers) {
  await extraDb.getPool().query(
    "INSERT INTO " + USAGE + " (usage_date, agent_code, fitur, " + COLUMNS.join(", ") + ") VALUES (?, ?, ?, " + COLUMNS.map(() => "?").join(", ") + ")"
      + " ON DUPLICATE KEY UPDATE " + COLUMNS.map((c) => c + " = " + c + " + VALUES(" + c + ")").join(", "),
    [dates.ymd(new Date()), kode, fitur].concat(COLUMNS.map((c) => numbers[c] || 0))
  );
}

// Once a day, whoever runs into it first.
async function tellBalance() {
  if (!(await supportDb.claimRun("ai-saldo", dates.ymd(new Date())))) return;
  await push.notifyAgents(SUPER_CODES, {
    title: "Saldo AI habis",
    body: "Claude berhenti menjawab karena saldo atau batas belanja habis. Isi lagi di Claude Console, menu Billing.",
    url: "/coach"
  });
}

// work(meter) asks the AI and gives its result, with `cadangan` when a spare
// provider answered. meter.onUsage and meter.onFailure go to the AI client;
// meter.fitur may still change (a chat that turns out to be about leads).
// A question that failed does not count for the limit.
async function run(kode, fitur, log, work) {
  const stored = extraDb.enabled();
  if (stored) await checkLimit(kode);
  const spent = { token_masuk: 0, token_keluar: 0, biaya: 0 };
  let empty = false;
  const meter = {
    fitur,
    onUsage(usage) {
      spent.token_masuk += usage.masuk;
      spent.token_keluar += usage.keluar;
      spent.biaya += usage.biaya;
    },
    onFailure(err) { if (err.code === "AI_SALDO") empty = true; }
  };
  const save = async (numbers) => {
    try {
      if (stored) await add(kode, meter.fitur, Object.assign({}, spent, numbers));
      if (empty) await tellBalance();
    } catch (err) {
      if (log) log.warn({ err: err && err.message }, "AI usage could not be recorded");
    }
  };
  let result;
  try {
    result = await work(meter);
  } catch (err) {
    meter.onFailure(err);
    await save({ gagal: isLimit(err) ? 1 : 0 });
    throw err;
  }
  await save({ jumlah: 1, cadangan: result && result.cadangan ? 1 : 0 });
  return result;
}

// For HPSAM and HPELS. biaya in dollars, an estimate from the tokens; the
// spare providers are not in it.
async function report() {
  const from = dates.addDays(dates.ymd(new Date()), -(REPORT_DAYS - 1));
  const sums = "SUM(jumlah) AS jumlah, SUM(cadangan) AS cadangan, SUM(gagal) AS gagal, SUM(biaya) AS biaya FROM " + USAGE + " WHERE usage_date >= ?";
  const [[perFitur], [perAgen], [perHari], names] = await Promise.all([
    extraDb.getPool().query("SELECT fitur AS nama, " + sums + " GROUP BY fitur", [from]),
    extraDb.getPool().query("SELECT agent_code AS nama, " + sums + " GROUP BY agent_code", [from]),
    extraDb.getPool().query("SELECT DATE_FORMAT(usage_date, '%Y-%m-%d') AS nama, " + sums + " GROUP BY usage_date ORDER BY usage_date DESC LIMIT 14", [from]),
    agents.getAgentDataFromSheet().catch(() => ({}))
  ]);
  const read = (rows, name) => rows.map((row) => ({
    nama: name(String(row.nama)), jumlah: Number(row.jumlah) || 0, cadangan: Number(row.cadangan) || 0, gagal: Number(row.gagal) || 0,
    biaya: (Number(row.biaya) || 0) / 1e6
  }));
  const most = (a, b) => b.biaya - a.biaya || b.jumlah - a.jumlah;
  const fitur = read(perFitur, (key) => FEATURES[key] || key).sort(most);
  return {
    hari: REPORT_DAYS,
    batas: dailyLimit(),
    biaya: fitur.reduce((total, row) => total + row.biaya, 0),
    fitur,
    agen: read(perAgen, (kode) => (names[kode] && names[kode].nama ? names[kode].nama + " (" + kode + ")" : kode)).sort(most),
    harian: read(perHari, (day) => day)
  };
}

module.exports = { run, report };
