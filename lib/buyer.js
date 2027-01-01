"use strict";

// Kebutuhan Buyer: what a buyer or renter is looking for, saved by their
// agent (each agent sees only their own). Every listing on Cari Listing,
// from any agent, is checked against each active need; when a listing
// starts to match (a new listing, or a revision such as a price drop) the
// agent gets a push and the listing shows as "Baru" on the need. A need
// stays active for 90 days, can be extended, and can be turned off.
//
// Matching follows Cari Listing's filters, with the price widened by 30%
// each way (lib/buyer.js matchesNeed).

const agents = require("./agents");
const access = require("./access");
const { FEATURES } = require("./config");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");
const push = require("./push");

const T = extraDb.TABLES;
const NEEDS = T.buyerNeeds.table;
const MATCHES = T.buyerMatches.table;
const LEADS = T.leads.table;

const ACTIVE_DAYS = 90;
const DAY_MS = 24 * 3600 * 1000;
const PRICE_TOLERANCE = 0.3;
// A listing created up to this long before the need was set counts as new
// when it first shows up (the import can run a while after the agent
// uploads it to Drive).
const NEW_LISTING_SLACK_MS = 2 * DAY_MS;
const MAX_NEEDS_PER_AGENT = 300;
const MAX_BUDGET = 1e13;
const KATEGORI = ["Jual", "Sewa"];
const TIPE = ["Rumah", "Tanah", "Ruko", "Apartemen", "Gudang", "Kost", "Ruang Usaha", "Kantor", "Pabrik"];
const HADAP = ["Utara", "Selatan", "Timur", "Barat", "Tenggara", "Timur Laut", "Barat Laut", "Barat Daya"];
const FURNISHED = ["Ya", "Semi", "Tidak"];
const LIMITS = { nama: 160, area: 255, catatan: 2000 };
const FILE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function codeOf(agent) {
  return String((agent && agent.kode) || "").toUpperCase().trim();
}

function canUse(agent) {
  return access.featuresFor(agent).buyer === true;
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

function oneLine(value, max, label) {
  const out = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (out.length > max) throw httpError(400, label + " maksimal " + max + " karakter.");
  return out;
}

function readId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw httpError(400, (label || "Kebutuhan") + " tidak valid.");
  return id;
}

function readMoney(value, label) {
  if (value === "" || value == null) return null;
  const digits = String(value).replace(/[^\d]/g, "");
  if (!digits) throw httpError(400, label + " harus angka.");
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n > MAX_BUDGET) throw httpError(400, label + " terlalu besar.");
  return n || null;
}

function readMin(value, label, max) {
  if (value === "" || value == null) return null;
  const n = Number(String(value).replace(/[^\d]/g, ""));
  if (!Number.isSafeInteger(n) || n > max) throw httpError(400, label + " tidak valid.");
  return n || null;
}

// One value from a fixed list (case-insensitive), or "".
function readChoice(value, options, label) {
  const v = String(value == null ? "" : value).trim().toLowerCase();
  if (!v) return "";
  const hit = options.find((o) => o.toLowerCase() === v);
  if (!hit) throw httpError(400, label + " tidak valid.");
  return hit;
}

// Several values from a fixed list, kept comma-separated.
function readChoices(value, options, label) {
  const parts = (Array.isArray(value) ? value : String(value == null ? "" : value).split(","))
    .map((v) => String(v).trim()).filter(Boolean);
  const out = [];
  parts.forEach((v) => {
    const hit = readChoice(v, options, label);
    if (out.indexOf(hit) < 0) out.push(hit);
  });
  return out.join(", ");
}

function splitList(value) {
  return String(value || "").split(",").map((v) => v.trim()).filter(Boolean);
}

function readFields(body) {
  const fields = {
    nama: oneLine(body.nama, LIMITS.nama, "Nama buyer"),
    kategori: readChoice(body.kategori, KATEGORI, "Jual / Sewa"),
    tipe: readChoices(body.tipe, TIPE, "Tipe"),
    area: splitList(oneLine(body.area, LIMITS.area, "Area")).join(", "),
    harga_min: readMoney(body.hargaMin, "Harga minimal"),
    harga_max: readMoney(body.hargaMax, "Harga maksimal"),
    lt_min: readMin(body.ltMin, "LT minimal", 10000000),
    lb_min: readMin(body.lbMin, "LB minimal", 10000000),
    kt_min: readMin(body.ktMin, "Kamar tidur minimal", 99),
    km_min: readMin(body.kmMin, "Kamar mandi minimal", 99),
    hadap: readChoices(body.hadap, HADAP, "Hadap"),
    furnished: readChoice(body.furnished, FURNISHED, "Furnished"),
    catatan: oneLine(body.catatan, LIMITS.catatan, "Catatan")
  };
  if (fields.harga_min != null && fields.harga_max != null && fields.harga_min > fields.harga_max) {
    throw httpError(400, "Harga minimal lebih besar dari maksimal.");
  }
  if (!fields.kategori) throw httpError(400, "Pilih Jual atau Sewa.");
  // Without any of these, every new listing of that kind would match.
  if (!fields.area && !fields.tipe && fields.harga_max == null) {
    throw httpError(400, "Isi minimal salah satu: area, tipe, atau harga maksimal.");
  }
  return fields;
}

function rowToNeed(row, now) {
  const expiresAt = db.fromDbDateTime(row.expires_at);
  const status = String(row.status || "aktif");
  const nama = String(row.lead_nama || row.nama || "");
  return {
    id: Number(row.id),
    leadId: row.lead_id == null ? null : Number(row.lead_id),
    nama,
    kategori: String(row.kategori || ""),
    tipe: String(row.tipe || ""),
    area: String(row.area || ""),
    hargaMin: row.harga_min == null ? null : Number(row.harga_min),
    hargaMax: row.harga_max == null ? null : Number(row.harga_max),
    ltMin: row.lt_min == null ? null : Number(row.lt_min),
    lbMin: row.lb_min == null ? null : Number(row.lb_min),
    ktMin: row.kt_min == null ? null : Number(row.kt_min),
    kmMin: row.km_min == null ? null : Number(row.km_min),
    hadap: String(row.hadap || ""),
    furnished: String(row.furnished || ""),
    catatan: String(row.catatan || ""),
    status,
    aktif: status === "aktif" && (!expiresAt || Date.parse(expiresAt) > (now || Date.now())),
    expiresAt,
    baselineAt: db.fromDbDateTime(row.baseline_at),
    createdAt: db.fromDbDateTime(row.created_at),
    updatedAt: db.fromDbDateTime(row.updated_at)
  };
}

const NEED_SELECT = "SELECT n.*, l.nama AS lead_nama FROM " + NEEDS + " n LEFT JOIN " + LEADS + " l ON l.id = n.lead_id";

async function findOwnNeed(kode, id, connection) {
  const [rows] = await (connection || pool()).query(NEED_SELECT + " WHERE n.id = ? AND n.agent_code = ?", [id, kode]);
  if (!rows.length) throw httpError(404, "Kebutuhan tidak ditemukan.");
  return rows[0];
}

// ---- matching ----

function lower(value) {
  return String(value == null ? "" : value).toLowerCase().trim();
}

function number(value) {
  const n = parseFloat(String(value == null ? "" : value).replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

function isSold(item) {
  return lower(item && item.sold) === "ya";
}

// The need's criteria, worked out once per check.
function compile(need) {
  return {
    kategori: lower(need.kategori),
    tipe: splitList(need.tipe).map(lower),
    area: splitList(need.area).map(lower),
    min: need.hargaMin ? need.hargaMin * (1 - PRICE_TOLERANCE) : 0,
    max: need.hargaMax ? need.hargaMax * (1 + PRICE_TOLERANCE) : 0,
    lt: need.ltMin || 0,
    lb: need.lbMin || 0,
    kt: need.ktMin || 0,
    km: need.kmMin || 0,
    hadap: splitList(need.hadap).map(lower),
    furnished: lower(need.furnished)
  };
}

function matchesNeed(c, item) {
  if (!item || !item.fileId || isSold(item)) return false;
  if (c.kategori && lower(item.kategori) !== c.kategori) return false;
  if (c.tipe.length && c.tipe.indexOf(lower(item.tipe)) < 0) return false;
  if (c.area.length) {
    const hay = lower(item.area) + " " + lower(item.fileName);
    if (!c.area.some((word) => hay.indexOf(word) >= 0)) return false;
  }
  const harga = Number(item.harga) || 0;
  if ((c.min || c.max) && !harga) return false;
  if (c.min && harga < c.min) return false;
  if (c.max && harga > c.max) return false;
  if (c.lt && number(item.luasTanah) < c.lt) return false;
  if (c.lb && number(item.luasBangunan) < c.lb) return false;
  if (c.kt && (parseInt(item.kamarTidur, 10) || 0) < c.kt) return false;
  if (c.km && (parseInt(item.kamarMandi, 10) || 0) < c.km) return false;
  // Like Cari Listing: a listing with no hadap on file is not left out.
  if (c.hadap.length && item.hadap && c.hadap.indexOf(lower(item.hadap)) < 0) return false;
  if (c.furnished && lower(item.furnished) !== c.furnished) return false;
  return true;
}

function matchingIds(need, all) {
  const c = compile(need);
  const ids = [];
  for (const item of all) if (matchesNeed(c, item)) ids.push(item.fileId);
  return ids;
}

// The listings matching a need when it is set (or its criteria change, or
// it is turned on again) are only a starting point: they are stored as
// already known, so only listings that match later bring a push.
async function setBaseline(needId, need, all) {
  const ids = matchingIds(need, all);
  const now = db.nowDb();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    await pool().query(
      "INSERT IGNORE INTO " + MATCHES + " (need_id, file_id, kind, matched_at, seen) VALUES "
        + chunk.map(() => "(?, ?, 'awal', ?, 1)").join(", "),
      chunk.reduce((acc, id) => acc.concat([needId, id, now]), [])
    );
  }
  await pool().query("UPDATE " + NEEDS + " SET baseline_at = ? WHERE id = ?", [now, needId]);
  return ids.length;
}

async function tryBaseline(needId) {
  try {
    const [rows] = await pool().query(NEED_SELECT + " WHERE n.id = ?", [needId]);
    if (!rows.length) return;
    await setBaseline(needId, rowToNeed(rows[0]), await listings.getListings());
  } catch (err) {
    // The cron sets it on its next run.
  }
}

// What buyers look for against what the office has, per area, for the
// dashboard: numbers only, never a buyer, an agent or a need. `all` is Cari
// Listing. A need with two areas counts in both, one without any under "".
//   rows  { area, kategori, dicari, stok, kosong }
//         stok    listings still for sale or rent with that area and kategori
//         kosong  needs that no listing matches on everything they ask for
async function demandPerArea(all) {
  const [needs] = await pool().query("SELECT * FROM " + NEEDS + " WHERE status = 'aktif' AND expires_at > ?", [db.nowDb()]);
  const open = all.filter((item) => item && item.fileId && !isSold(item));
  const groups = new Map();
  let unmatched = 0;
  needs.map((row) => rowToNeed(row)).forEach((need) => {
    const criteria = compile(need);
    const empty = !open.some((item) => matchesNeed(criteria, item));
    if (empty) unmatched++;
    const names = {};
    splitList(need.area).forEach((name) => { names[lower(name).replace(/\s+/g, " ")] = name.replace(/\s+/g, " "); });
    (Object.keys(names).length ? Object.keys(names) : [""]).forEach((word) => {
      const key = word + "|" + criteria.kategori;
      if (!groups.has(key)) {
        const stock = compile({ kategori: need.kategori, area: word });
        groups.set(key, {
          area: names[word] || "", kategori: need.kategori, dicari: 0, stok: open.filter((item) => matchesNeed(stock, item)).length, kosong: 0
        });
      }
      const group = groups.get(key);
      group.dicari++;
      if (empty) group.kosong++;
    });
  });
  return {
    total: needs.length,
    kosong: unmatched,
    rows: [...groups.values()].sort((a, b) => b.dicari - a.dicari || a.stok - b.stok || a.area.localeCompare(b.area, "id"))
  };
}

// ---- reading ----

async function newCounts(ids) {
  if (!ids.length) return {};
  const [rows] = await pool().query(
    "SELECT need_id, file_id FROM " + MATCHES + " WHERE seen = 0 AND need_id IN (" + ids.map(() => "?").join(", ") + ")", ids
  );
  const out = {};
  rows.forEach((r) => {
    const id = Number(r.need_id);
    (out[id] = out[id] || []).push(String(r.file_id));
  });
  return out;
}

async function list(agentCode) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const [rows] = await pool().query(NEED_SELECT + " WHERE n.agent_code = ? ORDER BY n.status = 'aktif' DESC, n.updated_at DESC LIMIT 500", [kode]);
  const now = Date.now();
  const needs = rows.map((row) => rowToNeed(row, now));
  let all = null;
  try { all = await listings.getListings(); } catch (err) { all = null; }
  const unseen = await newCounts(needs.map((n) => n.id));
  needs.forEach((need) => {
    if (!all) { need.matchCount = null; need.newCount = null; return; }
    const ids = matchingIds(need, all);
    const current = new Set(ids);
    need.matchCount = ids.length;
    // Only those that still match.
    need.newCount = (unseen[need.id] || []).filter((id) => current.has(id)).length;
  });
  return {
    needs,
    activeDays: ACTIVE_DAYS,
    priceTolerance: PRICE_TOLERANCE,
    options: { kategori: KATEGORI, tipe: TIPE, hadap: HADAP, furnished: FURNISHED },
    leads: access.featuresFor(agent).leads === true
  };
}

async function get(agentCode, id) {
  const agent = await requireUser(agentCode);
  return { need: rowToNeed(await findOwnNeed(codeOf(agent), readId(id))) };
}

// The listings that match a need now, for Cari Listing (?kebutuhan=<id>),
// with the ones the agent has not seen yet marked new. Opening them marks
// them seen.
async function matches(agentCode, id) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const needId = readId(id);
  const need = rowToNeed(await findOwnNeed(kode, needId));
  const all = await listings.getListings();
  const ids = matchingIds(need, all);
  const [rows] = await pool().query("SELECT file_id, kind, matched_at FROM " + MATCHES + " WHERE need_id = ? AND seen = 0", [needId]);
  const fresh = {};
  rows.forEach((r) => { fresh[String(r.file_id)] = { kind: String(r.kind), matchedAt: db.fromDbDateTime(r.matched_at) }; });
  const items = ids.map((fileId) => Object.assign({ fileId }, fresh[fileId] ? { baru: true, kind: fresh[fileId].kind, matchedAt: fresh[fileId].matchedAt } : {}));
  if (rows.length) await pool().query("UPDATE " + MATCHES + " SET seen = 1 WHERE need_id = ? AND seen = 0", [needId]);
  return { need, items, priceTolerance: PRICE_TOLERANCE };
}

// The agent's own active needs with listings they have not seen yet (baru),
// or that end within some days, for Pengingat.
async function attentionFor(agent, now, days) {
  if (!canUse(agent)) return [];
  const [rows] = await pool().query(
    NEED_SELECT + " WHERE n.agent_code = ? AND n.status = 'aktif' AND n.expires_at > ? AND (n.expires_at <= ?"
      + " OR EXISTS (SELECT 1 FROM " + MATCHES + " m WHERE m.need_id = n.id AND m.seen = 0)) ORDER BY n.expires_at, n.id LIMIT 200",
    [codeOf(agent), db.toDbDateTime(now), db.toDbDateTime(new Date(now.getTime() + days * DAY_MS))]
  );
  const needs = rows.map((row) => rowToNeed(row, now.getTime()));
  const unseen = await newCounts(needs.map((n) => n.id));
  const all = Object.keys(unseen).length ? await listings.getListings() : [];
  return needs.map((need) => {
    // Only those that still match, as on the page itself.
    const current = unseen[need.id] ? new Set(matchingIds(need, all)) : null;
    return { id: need.id, nama: need.nama, expiresAt: need.expiresAt, baru: current ? unseen[need.id].filter((id) => current.has(id)).length : 0 };
  });
}

// ---- writing ----

function expiresFrom(ms) {
  return db.toDbDateTime(new Date(ms + ACTIVE_DAYS * DAY_MS));
}

async function readLead(kode, leadId) {
  if (leadId == null || leadId === "") return null;
  const id = readId(leadId, "Lead");
  const [rows] = await pool().query("SELECT id, nama FROM " + LEADS + " WHERE id = ? AND agent_code = ?", [id, kode]);
  if (!rows.length) throw httpError(404, "Lead tidak ditemukan.");
  return { id: Number(rows[0].id), nama: String(rows[0].nama || "") };
}

// ---- from a lead (lib/leads.js) ----

function wholeRooms(value) {
  const n = parseInt(value, 10);
  return n > 0 && n <= 99 ? n : null;
}

// What a lead is looking for, as the body of a new need: Beli -> Jual. The
// lead's own notes stay behind; its "kriteria tambahan" becomes the catatan.
function needFromLead(lead) {
  return {
    leadId: lead.id,
    nama: lead.nama,
    kategori: lead.kebutuhan === "beli" ? "Jual" : lead.kebutuhan === "sewa" ? "Sewa" : "",
    tipe: TIPE.indexOf(lead.tipe) >= 0 ? lead.tipe : "",
    area: lead.area || "",
    hargaMin: lead.budgetMin || null,
    hargaMax: lead.budgetMax || null,
    ltMin: lead.ltMin || null,
    ktMin: wholeRooms(lead.kamarTidur),
    kmMin: wholeRooms(lead.kamarMandi),
    furnished: FURNISHED.indexOf(lead.furnished) >= 0 ? lead.furnished : "",
    catatan: String(lead.kriteria || "").split("\n").map((line) => line.trim()).filter(Boolean).join(", ")
  };
}

// What readFields would refuse, in the words of the Leads form; "" when the
// need can be made.
function missingForNeed(need) {
  if (!need.kategori) return "Pilih Beli atau Sewa dulu.";
  if (!need.area && !need.tipe && need.hargaMax == null) return "Isi area, tipe, atau budget maksimal dulu.";
  return "";
}

// The needs made from one lead, active ones first.
async function forLead(kode, leadId) {
  const [rows] = await pool().query(
    NEED_SELECT + " WHERE n.lead_id = ? AND n.agent_code = ? ORDER BY n.status = 'aktif' DESC, n.id DESC LIMIT 20", [leadId, kode]
  );
  return rows.map((row) => rowToNeed(row)).map((need) => ({ id: need.id, aktif: need.aktif }));
}

const CRITERIA = ["kategori", "tipe", "area", "harga_min", "harga_max", "lt_min", "lb_min", "kt_min", "km_min", "hadap", "furnished"];

async function save(agentCode, body) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const fields = readFields(body || {});
  const lead = await readLead(kode, body && body.leadId);
  if (lead && !fields.nama) fields.nama = lead.nama;
  if (!fields.nama) throw httpError(400, "Isi nama buyer atau pilih lead.");
  const now = db.nowDb();

  if (body && body.id) {
    const id = readId(body.id);
    const current = await findOwnNeed(kode, id);
    const changed = CRITERIA.some((key) => String(current[key] == null ? "" : current[key]) !== String(fields[key] == null ? "" : fields[key]));
    const cols = Object.keys(fields);
    await pool().query(
      "UPDATE " + NEEDS + " SET " + cols.map((c) => c + " = ?").join(", ") + ", lead_id = ?, updated_at = ?"
        + (changed ? ", baseline_at = NULL" : "") + " WHERE id = ? AND agent_code = ?",
      cols.map((c) => fields[c]).concat([lead ? lead.id : null, now, id, kode])
    );
    // New criteria: what matches them now is the new starting point.
    if (changed) {
      await pool().query("DELETE FROM " + MATCHES + " WHERE need_id = ?", [id]);
      await tryBaseline(id);
    }
    return get(kode, id);
  }

  const [[count]] = await pool().query("SELECT COUNT(*) AS n FROM " + NEEDS + " WHERE agent_code = ?", [kode]);
  if (Number(count.n) >= MAX_NEEDS_PER_AGENT) throw httpError(400, "Maksimal " + MAX_NEEDS_PER_AGENT + " kebutuhan. Hapus yang sudah tidak dipakai.");
  const cols = Object.keys(fields);
  const [result] = await pool().query(
    "INSERT INTO " + NEEDS + " (agent_code, lead_id, " + cols.join(", ") + ", status, expires_at, baseline_at, created_at, updated_at)"
      + " VALUES (?, ?, " + cols.map(() => "?").join(", ") + ", 'aktif', ?, NULL, ?, ?)",
    [kode, lead ? lead.id : null].concat(cols.map((c) => fields[c]), [expiresFrom(Date.now()), now, now])
  );
  const id = Number(result.insertId);
  await tryBaseline(id);
  return get(kode, id);
}

// Nonaktifkan / Aktifkan. Turning one on again starts a new 90 days, and
// what matches now is its new starting point.
async function setActive(agentCode, id, aktif) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const needId = readId(id);
  await findOwnNeed(kode, needId);
  const now = db.nowDb();
  if (aktif) {
    await pool().query(
      "UPDATE " + NEEDS + " SET status = 'aktif', expires_at = ?, baseline_at = NULL, updated_at = ? WHERE id = ? AND agent_code = ?",
      [expiresFrom(Date.now()), now, needId, kode]
    );
    await tryBaseline(needId);
  } else {
    await pool().query("UPDATE " + NEEDS + " SET status = 'nonaktif', updated_at = ? WHERE id = ? AND agent_code = ?", [now, needId, kode]);
  }
  return get(kode, needId);
}

// Perpanjang: 90 days from today.
async function extend(agentCode, id) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const needId = readId(id);
  const row = await findOwnNeed(kode, needId);
  if (String(row.status) !== "aktif") return setActive(kode, needId, true);
  await pool().query(
    "UPDATE " + NEEDS + " SET expires_at = ?, updated_at = ? WHERE id = ? AND agent_code = ?",
    [expiresFrom(Date.now()), db.nowDb(), needId, kode]
  );
  return get(kode, needId);
}

async function remove(agentCode, id) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const needId = readId(id);
  await findOwnNeed(kode, needId);
  await db.withTransaction(async (connection) => {
    await connection.query("DELETE FROM " + MATCHES + " WHERE need_id = ?", [needId]);
    await connection.query("DELETE FROM " + NEEDS + " WHERE id = ? AND agent_code = ?", [needId, kode]);
  });
  return { ok: true };
}

// ---- every 10 minutes (with the listing import) ----

function pushText(nama, kinds) {
  const baru = kinds.filter((k) => k === "baru").length;
  const update = kinds.length - baru;
  if (!update) return baru + " listing baru cocok untuk " + nama;
  if (!baru) return update + " listing diupdate dan sekarang cocok untuk " + nama;
  return kinds.length + " listing cocok untuk " + nama + " (" + baru + " baru, " + update + " diupdate)";
}

// What the last complete matching run looked at: the active needs and every
// listing. When both are the same on the next run, it would find nothing
// new, so the matching is skipped (the expiry step above it still runs).
// Kept per process; another process simply does the work once.
let lastMatchInput = "";

function matchInput(needs, all) {
  return require("crypto").createHash("sha1")
    .update(JSON.stringify(needs))
    .update(JSON.stringify(all))
    .digest("hex");
}

async function handleMatchCron(now) {
  if (FEATURES.buyer === "off") return { ok: true, skipped: true, reason: "feature_off" };
  if (!extraDb.enabled()) return { ok: true, skipped: true, reason: "no_database" };
  const current = now instanceof Date ? now : new Date();
  const nowDb = db.toDbDateTime(current);

  // Needs past their 90 days turn off, with one push each.
  const [expired] = await pool().query(
    NEED_SELECT + " WHERE n.status = 'aktif' AND n.expires_at <= ? LIMIT 500", [nowDb]
  );
  let expiredCount = 0;
  const agentMap = await agents.getAgentDataFromSheet();
  const reachable = (kode) => {
    const agent = agentMap[kode];
    return !!agent && agents.isAgentActive(agent) && canUse(agent);
  };
  for (const row of expired) {
    const [result] = await pool().query(
      "UPDATE " + NEEDS + " SET status = 'nonaktif', updated_at = ? WHERE id = ? AND status = 'aktif'", [nowDb, row.id]
    );
    if (!result.affectedRows) continue;
    expiredCount++;
    const kode = String(row.agent_code || "").toUpperCase();
    if (!reachable(kode)) continue;
    await push.notifyAgent(kode, {
      title: "Kebutuhan Buyer berakhir",
      body: "Kebutuhan " + (row.lead_nama || row.nama) + " sudah " + ACTIVE_DAYS + " hari dan dinonaktifkan. Buka untuk perpanjang.",
      url: "/kebutuhan#k" + row.id
    }).catch(() => {});
  }

  const [rows] = await pool().query(NEED_SELECT + " WHERE n.status = 'aktif' AND n.expires_at > ?", [nowDb]);
  // Only agents who still have the feature (and are active).
  const needs = rows.map((row) => Object.assign(rowToNeed(row, current.getTime()), { agentCode: String(row.agent_code || "").toUpperCase() }))
    .filter((need) => reachable(need.agentCode));
  if (!needs.length) return { ok: true, needs: 0, expired: expiredCount };
  const all = await listings.getListings();
  const input = matchInput(needs, all);
  if (input === lastMatchInput) {
    return { ok: true, needs: needs.length, baselined: 0, added: 0, notified: 0, expired: expiredCount, unchanged: true };
  }
  const byId = {};
  all.forEach((item) => { byId[item.fileId] = item; });
  const ready = needs.filter((need) => need.baselineAt);
  // Needs whose starting point could not be set when they were saved.
  let baselined = 0;
  for (const need of needs.filter((n) => !n.baselineAt)) {
    await setBaseline(need.id, need, all);
    baselined++;
  }

  const known = {};
  if (ready.length) {
    const ids = ready.map((n) => n.id);
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const [matchRows] = await pool().query(
        "SELECT need_id, file_id FROM " + MATCHES + " WHERE need_id IN (" + chunk.map(() => "?").join(", ") + ")", chunk
      );
      matchRows.forEach((r) => {
        const id = Number(r.need_id);
        (known[id] = known[id] || new Set()).add(String(r.file_id));
      });
    }
  }

  // agent -> [{ need, kinds }]
  const found = {};
  let added = 0;
  for (const need of ready) {
    const seen = known[need.id] || new Set();
    const fresh = matchingIds(need, all).filter((id) => !seen.has(id) && FILE_ID_RE.test(id));
    if (!fresh.length) continue;
    const baselineMs = Date.parse(need.baselineAt) || 0;
    const kinds = [];
    for (const fileId of fresh) {
      const item = byId[fileId];
      const kind = item && Number(item.dateCreated) >= baselineMs - NEW_LISTING_SLACK_MS ? "baru" : "update";
      const [result] = await pool().query(
        "INSERT IGNORE INTO " + MATCHES + " (need_id, file_id, kind, matched_at, seen) VALUES (?, ?, ?, ?, 0)",
        [need.id, fileId, kind, nowDb]
      );
      // Another run got there first: that run sends the push.
      if (result.affectedRows) kinds.push(kind);
    }
    if (!kinds.length) continue;
    added += kinds.length;
    (found[need.agentCode] = found[need.agentCode] || []).push({ need, kinds });
  }

  let notified = 0;
  for (const kode of Object.keys(found)) {
    const hits = found[kode];
    const message = hits.length === 1
      ? { title: "Kebutuhan Buyer", body: pushText(hits[0].need.nama, hits[0].kinds), url: "/?kebutuhan=" + hits[0].need.id }
      : {
        title: "Kebutuhan Buyer",
        body: "Listing cocok untuk " + hits.length + " kebutuhan: " + hits.slice(0, 3).map((h) => h.need.nama).join(", ") + (hits.length > 3 ? ", ..." : ""),
        url: "/kebutuhan"
      };
    await push.notifyAgent(kode, message).catch(() => {});
    notified++;
  }
  // Needs that got their starting point here look different next run, so
  // that run matches them once more before the skip applies.
  lastMatchInput = baselined ? "" : input;
  return { ok: true, needs: needs.length, baselined, added, notified, expired: expiredCount };
}

module.exports = {
  ACTIVE_DAYS,
  TIPE,
  HADAP,
  FURNISHED,
  PRICE_TOLERANCE,
  canUse,
  attentionFor,
  compile,
  matchesNeed,
  demandPerArea,
  needFromLead,
  missingForNeed,
  forLead,
  list,
  get,
  matches,
  save,
  setActive,
  extend,
  remove,
  handleMatchCron
};
