"use strict";

// Leads: an agent's buyers and renters. Each agent sees and changes only
// their own leads (not admins, not HPSAM). A lead has a status, a HOT mark,
// a next follow-up date, a timeline of notes and the listings offered to
// it. At 08:00 WIB an agent with follow-ups due gets one push.

const agents = require("./agents");
const access = require("./access");
const buyer = require("./buyer");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");
const push = require("./push");
const supportDb = require("./supportDb");

const T = extraDb.TABLES;
const LEADS = T.leads.table;
const NOTES = T.leadNotes.table;
const LINKS = T.leadListings.table;
const SURVEYS = T.surveys.table;
const BUYER_NEEDS = T.buyerNeeds.table;
const RENTALS = T.rentals.table;

const STATUSES = ["baru", "dihubungi", "survey", "negosiasi", "closing", "batal"];
const STATUS_LABELS = {
  baru: "Baru", dihubungi: "Dihubungi", survey: "Survey", negosiasi: "Negosiasi", closing: "Closing", batal: "Batal"
};
const OPEN_STATUSES = ["baru", "dihubungi", "survey", "negosiasi"];
const MAX_LEADS_PER_AGENT = 2000;
const MAX_LINKS = 50;
const MAX_BUDGET = 1e13;
const LIMITS = { nama: 160, hp: 32, sumber: 64, tipe: 64, area: 160, kamarTidur: 8, kamarMandi: 8, catatan: 5000, kriteria: 1000, note: 2000, alasan: 255 };
const MAX_LT = 10000000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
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
  return access.featuresFor(agent).leads === true;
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

function text(value, max, label) {
  const out = String(value == null ? "" : value).replace(/\r\n/g, "\n").trim();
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

function readBudget(value, label) {
  if (value === "" || value == null) return null;
  const digits = String(value).replace(/[^\d]/g, "");
  if (!digits) throw httpError(400, label + " harus angka.");
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n > MAX_BUDGET) throw httpError(400, label + " terlalu besar.");
  return n;
}

function readLt(value) {
  if (value === "" || value == null) return null;
  const n = Number(String(value).replace(/[^\d]/g, ""));
  if (!Number.isSafeInteger(n) || n > MAX_LT) throw httpError(400, "Luas tanah tidak valid.");
  return n || null;
}

function readFurnished(value) {
  const v = String(value == null ? "" : value).trim();
  if (v && buyer.FURNISHED.indexOf(v) < 0) throw httpError(400, "Furnished tidak valid.");
  return v || null;
}

function readDate(value) {
  const v = String(value == null ? "" : value).trim();
  if (!v) return null;
  if (!DATE_RE.test(v) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) throw httpError(400, "Tanggal follow-up tidak valid.");
  return v;
}

function readStatus(value, fallback) {
  const v = String(value == null ? "" : value).toLowerCase().trim();
  if (!v) return fallback;
  if (STATUSES.indexOf(v) < 0) throw httpError(400, "Status tidak valid.");
  return v;
}

function readId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw httpError(400, "Lead tidak valid.");
  return id;
}

function rowToLead(row) {
  return {
    id: Number(row.id),
    nama: String(row.nama || ""),
    hp: String(row.hp || ""),
    sumber: String(row.sumber || ""),
    kebutuhan: String(row.kebutuhan || ""),
    tipe: String(row.tipe || ""),
    area: String(row.area || ""),
    budgetMin: row.budget_min == null ? null : Number(row.budget_min),
    budgetMax: row.budget_max == null ? null : Number(row.budget_max),
    kamarTidur: String(row.kamar_tidur || ""),
    kamarMandi: String(row.kamar_mandi || ""),
    ltMin: row.lt_min == null ? null : Number(row.lt_min),
    furnished: String(row.furnished || ""),
    // What else the buyer wants, one per line. Unlike catatan this may be
    // shared (the group broadcast on the Leads page).
    kriteria: String(row.kriteria || ""),
    catatan: String(row.catatan || ""),
    status: String(row.status || "baru"),
    // Why it was cancelled; only a lead on Batal has one.
    alasanBatal: String(row.alasan_batal || ""),
    hot: Number(row.is_hot) === 1,
    nextFollowup: row.next_followup ? String(row.next_followup).slice(0, 10) : "",
    createdAt: db.fromDbDateTime(row.created_at),
    updatedAt: db.fromDbDateTime(row.updated_at),
    listingCount: row.listing_count == null ? undefined : Number(row.listing_count)
  };
}

const LEAD_COLUMNS = "l.id, l.nama, l.hp, l.sumber, l.kebutuhan, l.tipe, l.area, l.budget_min, l.budget_max,"
  + " l.kamar_tidur, l.catatan, l.status, l.is_hot, l.next_followup, l.created_at, l.updated_at, l.alasan_batal,"
  + " l.kamar_mandi, l.lt_min, l.furnished, l.kriteria";

async function findOwnLead(kode, id, connection) {
  const [rows] = await (connection || pool()).query(
    "SELECT " + LEAD_COLUMNS + " FROM " + LEADS + " l WHERE l.id = ? AND l.agent_code = ?", [id, kode]
  );
  if (!rows.length) throw httpError(404, "Lead tidak ditemukan.");
  return rows[0];
}

async function addNoteRow(connection, leadId, kode, kind, note) {
  await (connection || pool()).query(
    "INSERT INTO " + NOTES + " (lead_id, agent_code, kind, note, created_at) VALUES (?, ?, ?, ?, ?)",
    [leadId, kode, kind, note, db.nowDb()]
  );
}

async function touch(connection, leadId) {
  await (connection || pool()).query("UPDATE " + LEADS + " SET updated_at = ? WHERE id = ?", [db.nowDb(), leadId]);
}

// ---- reading ----

async function list(agentCode) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const [rows] = await pool().query(
    "SELECT " + LEAD_COLUMNS + ", (SELECT COUNT(*) FROM " + LINKS + " k WHERE k.lead_id = l.id) AS listing_count"
      + " FROM " + LEADS + " l WHERE l.agent_code = ? ORDER BY l.updated_at DESC LIMIT " + MAX_LEADS_PER_AGENT,
    [kode]
  );
  return {
    today: dates.ymd(new Date()),
    statuses: STATUSES.map((key) => ({ key, label: STATUS_LABELS[key] })),
    leads: rows.map(rowToLead)
  };
}

function listingSummary(item) {
  return {
    fileId: item.fileId,
    area: item.area,
    tipe: item.tipe,
    kategori: item.kategori,
    harga: item.harga,
    luasTanah: item.luasTanah,
    luasBangunan: item.luasBangunan,
    kamarTidur: item.kamarTidur,
    agen: item.agen,
    sold: item.sold,
    thumbnail: item.thumbnail
  };
}

async function get(agentCode, id) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const leadId = readId(id);
  const lead = rowToLead(await findOwnLead(kode, leadId));
  const [[notes], [links]] = await Promise.all([
    pool().query("SELECT id, kind, note, created_at FROM " + NOTES + " WHERE lead_id = ? ORDER BY created_at DESC, id DESC LIMIT 500", [leadId]),
    pool().query("SELECT file_id, created_at FROM " + LINKS + " WHERE lead_id = ? ORDER BY created_at DESC", [leadId])
  ]);
  let byId = {};
  if (links.length) {
    try {
      (await listings.getListings()).forEach((item) => { byId[item.fileId] = item; });
    } catch (err) {
      byId = null;
    }
  }
  lead.notes = notes.map((n) => ({ id: Number(n.id), kind: n.kind, note: n.note, createdAt: db.fromDbDateTime(n.created_at) }));
  lead.listings = links.map((link) => {
    const item = byId && byId[link.file_id];
    return item
      ? Object.assign(listingSummary(item), { linkedAt: db.fromDbDateTime(link.created_at) })
      : { fileId: link.file_id, missing: byId !== null, linkedAt: db.fromDbDateTime(link.created_at) };
  });
  lead.listingCount = links.length;
  // Its appointments on Jadwal Survey, newest first.
  if (access.featuresFor(agent).survey) {
    const [surveys] = await pool().query(
      "SELECT id, survey_date, survey_time, status, file_id, lokasi, hasil, hasil_catatan FROM " + SURVEYS
        + " WHERE lead_id = ? AND agent_code = ? ORDER BY survey_date DESC, survey_time DESC LIMIT 20",
      [leadId, kode]
    );
    lead.surveys = surveys.map((row) => {
      const item = byId && row.file_id ? byId[row.file_id] : null;
      return {
        id: Number(row.id),
        tanggal: String(row.survey_date).slice(0, 10),
        jam: String(row.survey_time || ""),
        status: String(row.status || ""),
        lokasi: String(row.lokasi || ""),
        hasil: String(row.hasil || ""),
        hasilCatatan: String(row.hasil_catatan || ""),
        listing: item ? listingSummary(item) : null
      };
    });
  }
  if (access.featuresFor(agent).buyer) lead.needs = await buyer.forLead(kode, leadId);
  return { lead, statuses: STATUSES.map((key) => ({ key, label: STATUS_LABELS[key] })) };
}

// ---- writing ----

function readLeadFields(body, current) {
  current = current || {};
  const nama = oneLine(body.nama, LIMITS.nama, "Nama");
  if (!nama) throw httpError(400, "Isi nama lead.");
  const kebutuhan = String(body.kebutuhan || "").toLowerCase().trim();
  if (kebutuhan && kebutuhan !== "beli" && kebutuhan !== "sewa") throw httpError(400, "Kebutuhan harus Beli atau Sewa.");
  const budgetMin = readBudget(body.budgetMin, "Budget minimal");
  const budgetMax = readBudget(body.budgetMax, "Budget maksimal");
  if (budgetMin != null && budgetMax != null && budgetMin > budgetMax) throw httpError(400, "Budget minimal lebih besar dari maksimal.");
  const status = readStatus(body.status, current.status || "baru");
  // A page from before these fields does not send them: they stay as they were.
  const added = (key, column, read) => (body[key] === undefined ? (current[column] == null ? null : current[column]) : read(body[key]));
  return {
    nama,
    hp: readHp(body.hp),
    sumber: oneLine(body.sumber, LIMITS.sumber, "Sumber"),
    kebutuhan,
    tipe: oneLine(body.tipe, LIMITS.tipe, "Tipe"),
    area: oneLine(body.area, LIMITS.area, "Area"),
    budget_min: budgetMin,
    budget_max: budgetMax,
    kamar_tidur: oneLine(body.kamarTidur, LIMITS.kamarTidur, "Kamar tidur"),
    catatan: text(body.catatan, LIMITS.catatan, "Catatan"),
    status,
    // A page that does not send the reason leaves it as it was.
    alasan_batal: status !== "batal" ? null
      : body.alasanBatal === undefined ? current.alasan_batal || null
        : oneLine(body.alasanBatal, LIMITS.alasan, "Alasan batal") || null,
    is_hot: body.hot == null ? (Number(current.is_hot) === 1 ? 1 : 0) : (body.hot === true || body.hot === 1 || body.hot === "1" || body.hot === "true" ? 1 : 0),
    next_followup: readDate(body.nextFollowup),
    kamar_mandi: added("kamarMandi", "kamar_mandi", (v) => oneLine(v, LIMITS.kamarMandi, "Kamar mandi") || null),
    lt_min: added("ltMin", "lt_min", readLt),
    furnished: added("furnished", "furnished", readFurnished),
    kriteria: added("kriteria", "kriteria", (v) => text(v, LIMITS.kriteria, "Kriteria tambahan").split("\n").map((line) => line.trim()).filter(Boolean).join("\n") || null)
  };
}

function statusNote(from, to, alasan) {
  return "Status: " + (STATUS_LABELS[from] || from) + " → " + (STATUS_LABELS[to] || to) + (alasan ? " (" + alasan + ")" : "");
}

// The timeline line for a change of status, or of the reason alone; "" when
// neither changed.
function changeNote(current, status, alasan) {
  if (current.status !== status) return statusNote(current.status, status, alasan);
  if (status === "batal" && (alasan || "") !== (current.alasan_batal || "")) return alasan ? "Alasan batal: " + alasan : "Alasan batal dihapus";
  return "";
}

function createdNote(status) {
  return "Lead dibuat (" + STATUS_LABELS[status] + ")";
}

// "Buatkan juga Kebutuhan Buyer" on a new lead. The lead is already saved by
// then and stays, whatever happens here: { id } or { alasan }.
async function makeNeed(agent, id, log) {
  const kode = codeOf(agent);
  try {
    const need = buyer.needFromLead(rowToLead(await findOwnLead(kode, id)));
    const missing = buyer.missingForNeed(need);
    if (missing) return { alasan: missing };
    return { id: (await buyer.save(kode, need)).need.id };
  } catch (err) {
    if (err.statusCode && err.statusCode < 500) return { alasan: err.message };
    if (log) log.warn({ err: err.message }, "Leads: could not make a Kebutuhan Buyer");
    return { alasan: "Coba lagi dari detail lead." };
  }
}

async function save(agentCode, body, log) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  body = body || {};
  if (body.id == null || body.id === "") {
    const fields = readLeadFields(body);
    const [[count]] = await pool().query("SELECT COUNT(*) AS n FROM " + LEADS + " WHERE agent_code = ?", [kode]);
    if (Number(count.n) >= MAX_LEADS_PER_AGENT) throw httpError(400, "Maksimal " + MAX_LEADS_PER_AGENT + " lead. Hapus lead lama dulu.");
    const now = db.nowDb();
    const id = await db.withTransaction(async (connection) => {
      const [result] = await connection.query(
        "INSERT INTO " + LEADS + " (agent_code, nama, hp, sumber, kebutuhan, tipe, area, budget_min, budget_max, kamar_tidur,"
          + " catatan, status, is_hot, next_followup, created_at, updated_at, alasan_batal, kamar_mandi, lt_min, furnished, kriteria)"
          + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [kode, fields.nama, fields.hp, fields.sumber, fields.kebutuhan, fields.tipe, fields.area, fields.budget_min,
          fields.budget_max, fields.kamar_tidur, fields.catatan, fields.status, fields.is_hot, fields.next_followup, now, now, fields.alasan_batal,
          fields.kamar_mandi, fields.lt_min, fields.furnished, fields.kriteria]
      );
      await addNoteRow(connection, result.insertId, kode, "status", createdNote(fields.status));
      return Number(result.insertId);
    });
    const wanted = body.buatKebutuhan === true && OPEN_STATUSES.indexOf(fields.status) >= 0 && buyer.canUse(agent);
    return Object.assign({ ok: true, id }, wanted ? { kebutuhanBuyer: await makeNeed(agent, id, log) } : {});
  }
  const leadId = readId(body.id);
  return db.withTransaction(async (connection) => {
    const current = await findOwnLead(kode, leadId, connection);
    const fields = readLeadFields(body, current);
    await connection.query(
      "UPDATE " + LEADS + " SET nama = ?, hp = ?, sumber = ?, kebutuhan = ?, tipe = ?, area = ?, budget_min = ?, budget_max = ?,"
        + " kamar_tidur = ?, catatan = ?, status = ?, is_hot = ?, next_followup = ?, alasan_batal = ?,"
        + " kamar_mandi = ?, lt_min = ?, furnished = ?, kriteria = ?, updated_at = ? WHERE id = ? AND agent_code = ?",
      [fields.nama, fields.hp, fields.sumber, fields.kebutuhan, fields.tipe, fields.area, fields.budget_min, fields.budget_max,
        fields.kamar_tidur, fields.catatan, fields.status, fields.is_hot, fields.next_followup, fields.alasan_batal,
        fields.kamar_mandi, fields.lt_min, fields.furnished, fields.kriteria, db.nowDb(), leadId, kode]
    );
    const changed = changeNote(current, fields.status, fields.alasan_batal);
    if (changed) await addNoteRow(connection, leadId, kode, "status", changed);
    return { ok: true, id: leadId };
  });
}

async function setHot(agentCode, id, hot) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const leadId = readId(id);
  await findOwnLead(kode, leadId);
  const value = hot === true || hot === 1 || hot === "1" || hot === "true" ? 1 : 0;
  await pool().query("UPDATE " + LEADS + " SET is_hot = ?, updated_at = ? WHERE id = ? AND agent_code = ?", [value, db.nowDb(), leadId, kode]);
  return { ok: true, hot: value === 1 };
}

// alasan: why it was cancelled, only for Batal. Sending Batal again with
// another reason corrects it; without one the reason stays.
async function setStatus(agentCode, id, status, alasan) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const leadId = readId(id);
  const next = readStatus(status, "");
  if (!next) throw httpError(400, "Status tidak valid.");
  return db.withTransaction(async (connection) => {
    const current = await findOwnLead(kode, leadId, connection);
    const reason = next !== "batal" ? null
      : alasan === undefined ? current.alasan_batal || null : oneLine(alasan, LIMITS.alasan, "Alasan batal") || null;
    const changed = changeNote(current, next, reason);
    if (!changed) return { ok: true, status: next };
    await connection.query(
      "UPDATE " + LEADS + " SET status = ?, alasan_batal = ?, updated_at = ? WHERE id = ? AND agent_code = ?",
      [next, reason, db.nowDb(), leadId, kode]
    );
    await addNoteRow(connection, leadId, kode, "status", changed);
    return { ok: true, status: next };
  });
}

// A note, and optionally the next follow-up date ("" clears it; with `done`
// the timeline says the follow-up was done instead of removed).
async function addNote(agentCode, body) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  body = body || {};
  const leadId = readId(body.id);
  const note = text(body.note, LIMITS.note, "Catatan");
  const hasFollowup = Object.prototype.hasOwnProperty.call(body, "nextFollowup");
  const followup = hasFollowup ? readDate(body.nextFollowup) : null;
  if (!note && !hasFollowup) throw httpError(400, "Tulis catatan dulu.");
  return db.withTransaction(async (connection) => {
    const current = await findOwnLead(kode, leadId, connection);
    if (note) await addNoteRow(connection, leadId, kode, "note", note);
    const oldFollowup = current.next_followup ? String(current.next_followup).slice(0, 10) : null;
    if (hasFollowup && followup !== oldFollowup) {
      await connection.query("UPDATE " + LEADS + " SET next_followup = ? WHERE id = ?", [followup, leadId]);
      await addNoteRow(connection, leadId, kode, "followup", followup ? "Follow-up berikutnya: " + followup
        : body.done === true ? "Follow-up selesai" : "Jadwal follow-up dihapus");
    }
    await touch(connection, leadId);
    return { ok: true };
  });
}

async function remove(agentCode, id) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const leadId = readId(id);
  return db.withTransaction(async (connection) => {
    const lead = await findOwnLead(kode, leadId, connection);
    // Its survey appointments stay on Jadwal Survey, under the client's name.
    await connection.query(
      "UPDATE " + SURVEYS + " SET lead_id = NULL, klien_nama = ?, klien_hp = ? WHERE lead_id = ? AND agent_code = ?",
      [lead.nama, lead.hp, leadId, kode]
    );
    // Its Kebutuhan Buyer entries stay too, under the buyer's name.
    await connection.query(
      "UPDATE " + BUYER_NEEDS + " SET lead_id = NULL, nama = IF(nama = '', ?, nama) WHERE lead_id = ? AND agent_code = ?",
      [lead.nama, leadId, kode]
    );
    // A TERSEWA listing stays rented out, without its tenant.
    await connection.query("UPDATE " + RENTALS + " SET lead_id = NULL WHERE lead_id = ?", [leadId]);
    await connection.query("DELETE FROM " + NOTES + " WHERE lead_id = ?", [leadId]);
    await connection.query("DELETE FROM " + LINKS + " WHERE lead_id = ?", [leadId]);
    await connection.query("DELETE FROM " + LEADS + " WHERE id = ? AND agent_code = ?", [leadId, kode]);
    return { ok: true };
  });
}

// Any listing on Cari Listing can be offered to a lead.
async function link(agentCode, id, fileId) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const leadId = readId(id);
  const target = String(fileId || "").trim();
  if (!FILE_ID_RE.test(target)) throw httpError(400, "Listing tidak valid.");
  await findOwnLead(kode, leadId);
  const item = (await listings.getListings()).find((x) => x.fileId === target);
  if (!item) throw httpError(404, "Listing tidak ditemukan.");
  return db.withTransaction(async (connection) => {
    const [[count]] = await connection.query("SELECT COUNT(*) AS n FROM " + LINKS + " WHERE lead_id = ?", [leadId]);
    if (Number(count.n) >= MAX_LINKS) throw httpError(400, "Maksimal " + MAX_LINKS + " listing per lead.");
    const [result] = await connection.query(
      "INSERT IGNORE INTO " + LINKS + " (lead_id, file_id, created_at) VALUES (?, ?, ?)", [leadId, target, db.nowDb()]
    );
    if (result.affectedRows) {
      const label = [item.tipe, item.area].filter(Boolean).join(" ") || item.fileName || target;
      await addNoteRow(connection, leadId, kode, "listing", "Listing ditawarkan: " + label);
      await touch(connection, leadId);
    }
    return { ok: true, added: result.affectedRows === 1 };
  });
}

async function unlink(agentCode, id, fileId) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const leadId = readId(id);
  const target = String(fileId || "").trim();
  if (!FILE_ID_RE.test(target)) throw httpError(400, "Listing tidak valid.");
  await findOwnLead(kode, leadId);
  await pool().query("DELETE FROM " + LINKS + " WHERE lead_id = ? AND file_id = ?", [leadId, target]);
  return { ok: true };
}

// For TERSEWA (lib/rentals.js): the lead who rents the listing must be the
// agent's own, and its timeline says what it rented.
async function requireOwn(kode, value) {
  const id = readId(value);
  await findOwnLead(kode, id);
  return id;
}

async function noteRental(kode, leadId, name) {
  await addNoteRow(null, leadId, kode, "listing", "Menyewa: " + name);
  await touch(null, leadId);
}

// Listing search used by Jadwal Survey: words must all match; sold
// listings are left out.
async function findListings(query) {
  const words = String(query || "").toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return { items: [] };
  const all = await listings.getListings();
  const items = [];
  for (const item of all) {
    if (item.sold) continue;
    const hay = [item.area, item.tipe, item.kategori, item.fileName, item.agen, item.kodeAgen, item.harga].join(" ").toLowerCase();
    if (words.every((word) => hay.indexOf(word) >= 0)) {
      items.push(listingSummary(item));
      if (items.length >= 20) break;
    }
  }
  return { items };
}

// A listing was taken down: it is no longer offered to anyone.
async function forgetListing(fileId) {
  if (!extraDb.enabled() || !FILE_ID_RE.test(String(fileId || ""))) return;
  await pool().query("DELETE FROM " + LINKS + " WHERE file_id = ?", [fileId]);
}

// Follow-ups due today or earlier, for Pengingat: the agent's own, like
// everything here.
async function dueFor(agent, today) {
  if (!canUse(agent)) return [];
  const [rows] = await pool().query(
    "SELECT id, nama, status, next_followup FROM " + LEADS + " WHERE agent_code = ? AND next_followup <= ?"
      + " AND status IN (" + OPEN_STATUSES.map(() => "?").join(", ") + ") ORDER BY next_followup, id LIMIT 200",
    [codeOf(agent), today].concat(OPEN_STATUSES)
  );
  return rows.map((row) => ({
    id: Number(row.id), nama: String(row.nama), status: STATUS_LABELS[row.status] || String(row.status), tanggal: String(row.next_followup)
  }));
}

// ---- 08:00 follow-up reminder ----

async function handleReminderCron(now) {
  const current = now instanceof Date ? now : new Date();
  const parts = dates.partsInTz(current);
  if (parts.hour !== 8) return { ok: true, skipped: true, reason: "outside_reminder_time" };
  if (!extraDb.enabled()) return { ok: true, skipped: true, reason: "no_database" };
  const today = dates.ymd(current);
  const [rows] = await pool().query(
    "SELECT agent_code, COUNT(*) AS n FROM " + LEADS + " WHERE next_followup IS NOT NULL AND next_followup <= ?"
      + " AND status IN (" + OPEN_STATUSES.map(() => "?").join(", ") + ") GROUP BY agent_code",
    [today].concat(OPEN_STATUSES)
  );
  if (!rows.length) return { ok: true, skipped: true, reason: "nothing_due", date: today };
  const agentMap = await agents.getAgentDataFromSheet();
  let notified = 0;
  for (const row of rows) {
    const kode = String(row.agent_code || "").toUpperCase();
    const agent = agentMap[kode];
    if (!agent || !agents.isAgentActive(agent) || !canUse(agent)) continue;
    if (!(await supportDb.claimRun("leads-followup", today + "|" + kode))) continue;
    const n = Number(row.n);
    await push.notifyAgent(kode, {
      title: "Follow-up Leads",
      body: n + " lead perlu di-follow up hari ini",
      url: "/leads?due=1"
    });
    notified++;
  }
  return { ok: true, date: today, agents: rows.length, notified };
}

// ---- counts for the dashboard ----

// Where a lead came from is free text and may hold a person's name
// ("Referensi Bu Ani"), so only these group names ever leave this file.
const SOURCE_GROUPS = [
  ["Instagram", /^(ig|insta|instagram)\b/],
  ["Facebook", /^(fb|facebook|marketplace)\b/],
  ["TikTok", /^(tiktok|tik tok)\b/],
  ["WhatsApp", /^(wa|whatsapp)\b/],
  ["Website", /^(web|website)\b/],
  ["Rumah123", /^rumah ?123\b/],
  ["OLX", /^olx\b/],
  ["Walk-in", /^walk ?in\b/],
  ["Referensi", /^(ref|referensi|referral|referal)\b/],
  ["Spanduk", /^(spanduk|banner|plang)\b/]
];

function sourceGroup(value) {
  const words = String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!words) return "Belum diisi";
  const group = SOURCE_GROUPS.find((g) => g[1].test(words));
  return group ? group[0] : "Lainnya";
}

// Leads per agent for the dashboard (HPSAM and HPELS): numbers only, never a
// name, a phone number or anything an agent typed. The caller checks access.
// firstDay (YYYY-MM-DD): leads made before it are counted together as month
// "". sameDay: also count the leads made up to and including that day.
//   rows      [kode, month made, status now, source group, count, count up to sameDay]
//   closings  [kode, month it became Closing, count, count up to sameDay]
async function countsPerAgent(firstDay, sameDay) {
  extraDb.requireEnabled();
  const from = startOfDay(firstDay);
  const until = startOfDay(dates.addDays(sameDay, 1));
  const [[made], [closed]] = await Promise.all([
    pool().query(
      "SELECT agent_code, IF(created_at < ?, '', DATE_FORMAT(created_at + INTERVAL 7 HOUR, '%Y-%m')) AS bulan, status, sumber,"
        + " COUNT(*) AS n, SUM(created_at < ?) AS n_same FROM " + LEADS + " GROUP BY agent_code, bulan, status, sumber",
      [from, until]
    ),
    // When it became Closing: its last such note, or its last change for a
    // lead without one.
    pool().query(
      "SELECT agent_code, IF(closed_at < ?, '', DATE_FORMAT(closed_at + INTERVAL 7 HOUR, '%Y-%m')) AS bulan,"
        + " COUNT(*) AS n, SUM(closed_at < ?) AS n_same FROM ("
        + "SELECT l.agent_code, COALESCE((SELECT MAX(n.created_at) FROM " + NOTES + " n WHERE n.lead_id = l.id AND n.kind = 'status'"
        + " AND (n.note LIKE ? OR n.note = ?)), l.updated_at) AS closed_at FROM " + LEADS + " l WHERE l.status = 'closing') c"
        + " GROUP BY agent_code, bulan",
      [from, until, "%→ " + STATUS_LABELS.closing, createdNote("closing")]
    )
  ]);
  const groups = new Map();
  made.forEach((row) => {
    const parts = [String(row.agent_code || "").toUpperCase().trim(), String(row.bulan || ""), String(row.status || "baru"), sourceGroup(row.sumber)];
    const key = parts.join("|");
    const item = groups.get(key) || parts.concat([0, 0]);
    item[4] += Number(row.n) || 0;
    item[5] += Number(row.n_same) || 0;
    groups.set(key, item);
  });
  return {
    rows: Array.from(groups.values()),
    closings: closed.map((row) => [
      String(row.agent_code || "").toUpperCase().trim(), String(row.bulan || ""), Number(row.n) || 0, Number(row.n_same) || 0
    ]),
    statuses: STATUSES.map((key) => ({ key, label: STATUS_LABELS[key] }))
  };
}

// How many leads an agent added on one (WIB) day.
async function countMadeOn(kode, dateKey) {
  const [rows] = await pool().query(
    "SELECT COUNT(*) AS n FROM " + LEADS + " WHERE agent_code = ? AND created_at >= ? AND created_at < ?",
    [kode, startOfDay(dateKey), startOfDay(dates.addDays(dateKey, 1))]
  );
  return Number(rows[0].n) || 0;
}

// The first moment of a WIB day, as the UTC text the tables hold.
function startOfDay(key) {
  return db.toDbDateTime(new Date(key + "T00:00:00+07:00"));
}

module.exports = {
  countMadeOn,
  STATUSES,
  STATUS_LABELS,
  OPEN_STATUSES,
  sourceGroup,
  canUse,
  dueFor,
  list,
  get,
  save,
  setHot,
  setStatus,
  addNote,
  remove,
  link,
  unlink,
  findListings,
  listingSummary,
  forgetListing,
  requireOwn,
  noteRental,
  countsPerAgent,
  handleReminderCron
};
