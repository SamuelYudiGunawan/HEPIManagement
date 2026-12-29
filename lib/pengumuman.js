"use strict";

// Pengumuman Kantor. Only super codes (HPSAM, HPELS) write; everyone reads
// the ones meant for their role. Photos go to Drive, like Saran.
//
// Each recipient has a read marker, for the badge in the menu, the "Dibaca
// X/Y" the writers see, and the pop-up: an unread Penting one is shown once
// when the app is opened, on whatever page (static/js/hepi-announce.js).

const access = require("./access");
const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const drive = require("./drive");
const extraDb = require("./extraDb");
const postPhotos = require("./postPhotos");
const push = require("./push");
const { SUPER_CODES } = require("./config");

const TABLE = extraDb.TABLES.announcements.table;
const READS = extraDb.TABLES.announcementReads.table;
const FOLDER_NAME = "PENGUMUMAN";
const MAX_PHOTOS = postPhotos.MAX_PHOTOS;
const MAX_JUDUL = 120;
const MAX_ISI = 3000;
const LIST_LIMIT = 100;
// More than this in one go would only be tapped away.
const POPUP_LIMIT = 3;
const TARGETS = ["agent", "admin", "adminkantor"];

const COLUMNS = "id, agent_code, agent_name, judul, isi, penting, sematkan, sampai, targets, folder_id, photo_ids, created_at, updated_at";

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function pool() {
  return extraDb.getPool();
}

function codeOf(agent) {
  return String((agent && agent.kode) || "").toUpperCase().trim();
}

function canUse(agent) {
  return access.featuresFor(agent).pengumuman === true;
}

// Like Saran: whether or not the new menu (FEATURE_NAV) is on.
function canWrite(agent) {
  return canUse(agent) && SUPER_CODES.indexOf(codeOf(agent)) >= 0;
}

// The office role an announcement can be meant for. A super code is still an
// admin (or whatever its status says) here; it sees the rest as a writer.
function targetRole(agent) {
  const status = String((agent && agent.status) || "").toLowerCase().trim();
  return status === "admin" || status === "adminkantor" ? status : "agent";
}

async function loadAgent(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (!canUse(agent)) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  return agent;
}

async function loadWriter(agentCode) {
  const agent = await loadAgent(agentCode);
  if (!canWrite(agent)) throw httpError(403, "Hanya pengelola yang bisa menulis pengumuman.");
  return agent;
}

function readId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw httpError(400, "Pengumuman tidak valid.");
  return id;
}

function targetsOf(row) {
  return String(row.targets || "").split(",").filter(Boolean);
}

// The writer already knows it, so never counts as someone who must read it.
function isRecipient(agent, row) {
  return codeOf(agent) !== String(row.agent_code || "").toUpperCase()
    && targetsOf(row).indexOf(targetRole(agent)) >= 0;
}

function isOver(row, today) {
  return !!row.sampai && row.sampai < today;
}

function rowToItem(row) {
  return {
    id: Number(row.id),
    nama: String(row.agent_name || row.agent_code || ""),
    judul: String(row.judul || ""),
    isi: String(row.isi || ""),
    penting: Number(row.penting) === 1,
    fotoIds: postPhotos.parseIds(row.photo_ids),
    createdAt: db.fromDbDateTime(row.created_at)
  };
}

async function allRecipients() {
  const map = await agents.getAgentDataFromSheet();
  return Object.keys(map).map((kode) => map[kode]).filter((a) => agents.isAgentActive(a) && canUse(a));
}

// Pinned first, then newest. Writers also get the ones past "Berlaku sampai"
// (last) and how many of the recipients have read each.
async function list(agentCode) {
  const agent = await loadAgent(agentCode);
  const kode = codeOf(agent);
  const writer = canWrite(agent);
  const today = dates.ymd(new Date());
  const over = "(a.sampai IS NOT NULL AND a.sampai < ?)";
  const [rows] = await pool().query(
    "SELECT " + COLUMNS.split(", ").map((c) => "a." + c).join(", ") + ", r.read_at FROM " + TABLE + " a"
      + " LEFT JOIN " + READS + " r ON r.announcement_id = a.id AND r.agent_code = ?"
      + (writer ? "" : " WHERE FIND_IN_SET(?, a.targets) AND NOT " + over)
      + " ORDER BY " + over + ", a.sematkan DESC, a.created_at DESC, a.id DESC LIMIT " + LIST_LIMIT,
    writer ? [kode, today] : [kode, targetRole(agent), today, today]
  );
  const items = rows.map((row) => Object.assign(rowToItem(row), {
    sematkan: Number(row.sematkan) === 1,
    sampai: row.sampai || "",
    unread: isRecipient(agent, row) && !row.read_at && !isOver(row, today)
  }));
  const out = { canWrite: writer, maxPhotos: MAX_PHOTOS, maxJudul: MAX_JUDUL, maxIsi: MAX_ISI, items };
  if (writer && rows.length) {
    const people = await allRecipients();
    const [reads] = await pool().query(
      "SELECT announcement_id, agent_code FROM " + READS + " WHERE announcement_id IN (?)",
      [rows.map((row) => row.id)]
    );
    const readBy = {};
    reads.forEach((r) => { (readBy[r.announcement_id] = readBy[r.announcement_id] || new Set()).add(String(r.agent_code).toUpperCase()); });
    rows.forEach((row, i) => {
      const to = people.filter((a) => isRecipient(a, row));
      items[i].targets = targetsOf(row);
      items[i].over = isOver(row, today);
      items[i].total = to.length;
      items[i].read = to.filter((a) => readBy[row.id] && readBy[row.id].has(codeOf(a))).length;
    });
  }
  return out;
}

async function readRow(id) {
  const [rows] = await pool().query("SELECT " + COLUMNS + " FROM " + TABLE + " WHERE id = ?", [id]);
  if (!rows[0]) throw httpError(404, "Pengumuman tidak ditemukan. Mungkin sudah dihapus.");
  return rows[0];
}

// Who has and has not read it, for the writers.
async function readers(agentCode, body) {
  await loadWriter(agentCode);
  const row = await readRow(readId(body && body.id));
  const [reads] = await pool().query("SELECT agent_code, read_at FROM " + READS + " WHERE announcement_id = ?", [row.id]);
  const at = {};
  reads.forEach((r) => { at[String(r.agent_code).toUpperCase()] = db.fromDbDateTime(r.read_at); });
  const people = (await allRecipients()).filter((a) => isRecipient(a, row))
    .map((a) => ({ nama: a.nama || codeOf(a), at: at[codeOf(a)] || "" }))
    .sort((a, b) => a.nama.localeCompare(b.nama, "id"));
  return { unread: people.filter((p) => !p.at), read: people.filter((p) => p.at) };
}

function readFields(fields) {
  const judul = postPhotos.cleanText(fields.judul).replace(/\s+/g, " ");
  const isi = postPhotos.cleanText(fields.isi);
  if (!judul) throw httpError(400, "Isi judulnya dulu.");
  if (judul.length > MAX_JUDUL) throw httpError(400, "Judul terlalu panjang (maksimal " + MAX_JUDUL + " karakter).");
  if (!isi) throw httpError(400, "Tulis isi pengumumannya dulu.");
  if (isi.length > MAX_ISI) throw httpError(400, "Pengumuman terlalu panjang (maksimal " + MAX_ISI + " karakter).");
  const wanted = String(fields.targets || "").split(",");
  const targets = TARGETS.filter((role) => wanted.indexOf(role) >= 0);
  if (!targets.length) throw httpError(400, "Pilih dulu pengumuman ini untuk siapa.");
  let sampai = String(fields.sampai || "").trim() || null;
  if (sampai) {
    try {
      dates.parseDateInput(sampai);
    } catch (err) {
      throw httpError(400, "Tanggal \"Berlaku sampai\" tidak valid.");
    }
  }
  const yes = (name) => (fields[name] === "1" || fields[name] === "true" ? 1 : 0);
  return { judul, isi, targets, sampai, penting: yes("penting"), sematkan: yes("sematkan") };
}

// A new announcement (pushed to everyone it is for), or changes to one. A
// change keeps the read markers and sends nothing: it is meant for a typo or
// a new date, not for a second round.
async function save(agentCode, fields, files) {
  const agent = await loadWriter(agentCode);
  const kode = codeOf(agent);
  const input = readFields(fields || {});
  const photos = postPhotos.photosFrom(files);
  const now = new Date();
  const today = dates.ymd(now);
  const old = fields.id ? await readRow(readId(fields.id)) : null;
  if (input.sampai && input.sampai < today && (!old || old.sampai !== input.sampai)) {
    throw httpError(400, "Tanggal \"Berlaku sampai\" sudah lewat.");
  }

  const before = old ? postPhotos.parseIds(old.photo_ids) : [];
  const keep = postPhotos.parseIds(fields.keep);
  const kept = before.filter((id) => keep.indexOf(id) >= 0);
  if (kept.length + photos.length > MAX_PHOTOS) throw httpError(400, "Maksimal " + MAX_PHOTOS + " foto.");
  // Photos go to Drive first; the announcement is saved only once they are
  // there. Added ones get their own names beside the first upload's.
  let folderId = old ? old.folder_id : "";
  let added = [];
  if (photos.length) {
    if (!folderId) folderId = await postPhotos.createFolder(FOLDER_NAME, kode, now);
    added = await postPhotos.uploadPhotos(folderId, photos, old ? "tambahan-" + now.getTime() + "-" : "foto");
  }
  const ids = JSON.stringify(kept.concat(added));

  if (old) {
    await pool().query(
      "UPDATE " + TABLE + " SET judul = ?, isi = ?, penting = ?, sematkan = ?, sampai = ?, targets = ?, folder_id = ?, photo_ids = ?, updated_at = ? WHERE id = ?",
      [input.judul, input.isi, input.penting, input.sematkan, input.sampai, input.targets.join(","), folderId, ids, db.nowDb(), old.id]
    );
    trashQuietly(before.filter((id) => kept.indexOf(id) < 0));
    return { ok: true, id: Number(old.id) };
  }

  const [result] = await pool().query(
    "INSERT INTO " + TABLE + " (agent_code, agent_name, judul, isi, penting, sematkan, sampai, targets, folder_id, photo_ids, created_at, updated_at)"
      + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [kode, String(agent.nama || kode).slice(0, 160), input.judul, input.isi, input.penting, input.sematkan, input.sampai,
      input.targets.join(","), folderId, ids, db.toDbDateTime(now), db.toDbDateTime(now)]
  );
  const id = Number(result.insertId);
  const row = { agent_code: kode, targets: input.targets.join(",") };
  const to = (await allRecipients()).filter((a) => isRecipient(a, row)).map(codeOf);
  const text = input.isi.replace(/\s+/g, " ");
  // Not waited for: with many phones it can take a while, and the
  // announcement is there whether or not every push arrives.
  push.notifyAgents(to, {
    title: input.penting ? "Pengumuman PENTING" : "Pengumuman baru",
    body: input.judul + "\n" + (text.length > 100 ? text.slice(0, 97) + "..." : text),
    url: "/pengumuman#p" + id
  });
  return { ok: true, id, sentTo: to.length };
}

// Removed photos go to Drive's trash (kept there for about 30 days).
function trashQuietly(ids) {
  ids.filter(Boolean).forEach((id) => { drive.trashFile(id).catch(() => {}); });
}

async function remove(agentCode, body) {
  await loadWriter(agentCode);
  const row = await readRow(readId(body && body.id));
  await pool().query("DELETE FROM " + READS + " WHERE announcement_id = ?", [row.id]);
  await pool().query("DELETE FROM " + TABLE + " WHERE id = ?", [row.id]);
  trashQuietly([row.folder_id]);
  return { ok: true };
}

// Only for announcements this agent is a recipient of; anything else is
// ignored (a writer opening their own, one that was just deleted).
async function markRead(agentCode, body) {
  const agent = await loadAgent(agentCode);
  const ids = (Array.isArray(body && body.ids) ? body.ids : []).slice(0, LIST_LIMIT).map(readId);
  if (!ids.length) return { ok: true };
  await pool().query(
    "INSERT IGNORE INTO " + READS + " (announcement_id, agent_code, read_at)"
      + " SELECT id, ?, ? FROM " + TABLE + " WHERE id IN (?) AND agent_code <> ? AND FIND_IN_SET(?, targets)",
    [codeOf(agent), db.nowDb(), ids, codeOf(agent), targetRole(agent)]
  );
  return { ok: true };
}

// What this agent still has to read, Penting first. For the badge, the
// pop-up.
async function unreadFor(agent) {
  if (!canUse(agent)) return [];
  const kode = codeOf(agent);
  const [rows] = await pool().query(
    "SELECT " + COLUMNS.split(", ").map((c) => "a." + c).join(", ") + " FROM " + TABLE + " a"
      + " LEFT JOIN " + READS + " r ON r.announcement_id = a.id AND r.agent_code = ?"
      + " WHERE r.announcement_id IS NULL AND a.agent_code <> ? AND FIND_IN_SET(?, a.targets)"
      + " AND (a.sampai IS NULL OR a.sampai >= ?)"
      + " ORDER BY a.penting DESC, a.created_at DESC, a.id DESC LIMIT " + LIST_LIMIT,
    [kode, kode, targetRole(agent), dates.ymd(new Date())]
  );
  return rows.map(rowToItem);
}

// For Pengingat: what is unread, and what was read (or written) by this agent
// but still has a "Berlaku sampai" day to come. Reading one, or closing its
// pop-up, must not make a deadline disappear.
async function currentFor(agent, today) {
  if (!canUse(agent)) return [];
  const kode = codeOf(agent);
  const [rows] = await pool().query(
    "SELECT a.id, a.judul, a.penting, a.sampai, (r.announcement_id IS NULL AND a.agent_code <> ?) AS unread FROM " + TABLE + " a"
      + " LEFT JOIN " + READS + " r ON r.announcement_id = a.id AND r.agent_code = ?"
      + " WHERE FIND_IN_SET(?, a.targets) AND (a.sampai >= ? OR (a.sampai IS NULL AND r.announcement_id IS NULL AND a.agent_code <> ?))"
      + " ORDER BY a.penting DESC, a.created_at DESC, a.id DESC LIMIT " + LIST_LIMIT,
    [kode, kode, targetRole(agent), today, kode]
  );
  return rows.map((row) => ({
    id: Number(row.id), judul: String(row.judul || ""), penting: Number(row.penting) === 1,
    sampai: row.sampai || "", unread: Number(row.unread) === 1
  }));
}

module.exports = {
  POPUP_LIMIT,
  canUse,
  list,
  readers,
  save,
  remove,
  markRead,
  unreadFor,
  currentFor
};
