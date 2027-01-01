"use strict";

// The transaction value of each closing (FEATURE_CLOSING_NILAI), filled in on
// the Closing page by the people who record closings. The number of closings
// stays closing_count in hepi_daily_activity, which the scores use; this only
// adds what each was worth, for Target. When two agents close one sale, both
// get a row with the full value (the office counts its own total elsewhere).

const activityDb = require("./activityDb");
const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");

const TABLE = extraDb.TABLES.closingValues.table;
const KATEGORI = ["Jual", "Sewa"];
// Below this it is almost certainly typed in juta by mistake.
const MIN_NILAI = 100000;
const MAX_NILAI = 1000000000000;
// Target counts from this year on.
const FIRST_DAY = "2027-01-01";
const RECENT_DAYS = 90;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function enabledFor(agent) {
  return extraDb.enabled() && activityDb.enabled() && agents.featureVisible("closingNilai", agent);
}

function readNilai(value) {
  const text = String(value == null ? "" : value).trim();
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < MIN_NILAI || n > MAX_NILAI) {
    throw httpError(400, "Nilai transaksi harus angka rupiah lengkap, antara Rp100.000 dan Rp1 triliun.");
  }
  return n;
}

function readKategori(value) {
  const kategori = KATEGORI.find((k) => k === value);
  if (!kategori) throw httpError(400, "Pilih Jual atau Sewa.");
  return kategori;
}

// The value sent with a new closing, or null: it may be added later.
function readNew(by, item) {
  if (!item || item.nilai == null || String(item.nilai).trim() === "" || !enabledFor(by)) return null;
  return { nilai: readNilai(item.nilai), kategori: readKategori(item.kategori) };
}

async function insert(connection, by, items) {
  const now = db.nowDb();
  for (const item of items) {
    await connection.query(
      "INSERT INTO " + TABLE + " (closing_date, agent_code, nilai, kategori, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [item.dateKey, item.kode, item.nilai, item.kategori, by.kode, now, by.kode, now]
    );
  }
}

// Closings of this year (at least the last 90 days, but none from before
// Target existed), newest first. One
// without a value yet has id null; a value whose closing was taken back in
// Koreksi is marked "lebih".
async function recent(agentCode) {
  const by = await agents.requireClosingAccess(agentCode);
  if (!enabledFor(by)) return { nilai: false, items: [] };
  const today = dates.ymd(new Date());
  const from = [FIRST_DAY, [today.slice(0, 4) + "-01-01", dates.addDays(today, -RECENT_DAYS)].sort()[0]].sort()[1];
  const pool = extraDb.getPool();
  const [[days], [values], map] = await Promise.all([
    pool.query(
      "SELECT DATE_FORMAT(activity_date, '%Y-%m-%d') AS tanggal, agent_code, agent_name, closing_count FROM hepi_daily_activity"
        + " WHERE activity_date >= ? AND closing_count <> 0", [from]
    ),
    pool.query("SELECT id, DATE_FORMAT(closing_date, '%Y-%m-%d') AS tanggal, agent_code, nilai, kategori FROM " + TABLE
      + " WHERE closing_date >= ? ORDER BY id", [from]),
    agents.getAgentDataFromSheet()
  ]);
  const groups = new Map();
  const groupOf = (tanggal, code) => {
    const kode = String(code || "").toUpperCase().trim();
    const key = tanggal + "|" + kode;
    if (!groups.has(key)) groups.set(key, { tanggal, kode, nama: (map[kode] && map[kode].nama) || kode, jumlah: 0, values: [] });
    return groups.get(key);
  };
  days.forEach((row) => {
    const group = groupOf(String(row.tanggal), row.agent_code);
    group.jumlah += Number(row.closing_count) || 0;
    if (!map[group.kode] && row.agent_name) group.nama = String(row.agent_name);
  });
  values.forEach((row) => groupOf(String(row.tanggal), row.agent_code).values.push({ id: Number(row.id), nilai: Number(row.nilai), kategori: String(row.kategori) }));
  const items = [];
  groups.forEach((group) => {
    const base = { tanggal: group.tanggal, kode: group.kode, nama: group.nama };
    group.values.forEach((value, i) => items.push(Object.assign({}, base, value, { lebih: i >= group.jumlah })));
    for (let i = group.values.length; i < group.jumlah; i++) items.push(Object.assign({}, base, { id: null, nilai: null, kategori: "", lebih: false }));
  });
  items.sort((a, b) => b.tanggal.localeCompare(a.tanggal) || a.nama.localeCompare(b.nama, "id") || (a.id || 0) - (b.id || 0));
  return { nilai: true, items };
}

// body.id: change (or with hapus, take away) a value. Without: add one to a
// closing that has none.
async function save(agentCode, body) {
  const by = await agents.requireClosingAccess(agentCode);
  if (!enabledFor(by)) throw httpError(403, "Nilai transaksi belum tersedia.");
  body = body || {};
  if (body.id != null) {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id < 1) throw httpError(400, "Closing tidak valid.");
    const [result] = body.hapus === true
      ? await extraDb.getPool().query("DELETE FROM " + TABLE + " WHERE id = ?", [id])
      : await extraDb.getPool().query(
        "UPDATE " + TABLE + " SET nilai = ?, kategori = ?, updated_by = ?, updated_at = ? WHERE id = ?",
        [readNilai(body.nilai), readKategori(body.kategori), by.kode, db.nowDb(), id]
      );
    if (!result.affectedRows) throw httpError(404, "Nilai ini sudah tidak ada. Muat ulang halaman.");
    return recent(agentCode);
  }
  const item = { kode: String(body.kode || "").toUpperCase().trim(), nilai: readNilai(body.nilai), kategori: readKategori(body.kategori) };
  try {
    item.dateKey = dates.toDateKey(dates.parseDateInput(body.tanggal));
  } catch (err) {
    throw httpError(400, "Tanggal tidak valid.");
  }
  await db.withRetry(async (connection) => {
    // The closing's own row is locked, so two people cannot both fill the
    // same gap.
    const [days] = await connection.query(
      "SELECT closing_count FROM hepi_daily_activity WHERE activity_date = ? AND agent_code = ? FOR UPDATE", [item.dateKey, item.kode]
    );
    const [[have]] = await connection.query("SELECT COUNT(*) AS n FROM " + TABLE + " WHERE closing_date = ? AND agent_code = ?", [item.dateKey, item.kode]);
    if (!days.length || Number(have.n) >= Number(days[0].closing_count)) throw httpError(409, "Closing ini sudah punya nilai. Muat ulang halaman.");
    await insert(connection, by, [item]);
  });
  return recent(agentCode);
}

module.exports = { readNew, insert, recent, save };
