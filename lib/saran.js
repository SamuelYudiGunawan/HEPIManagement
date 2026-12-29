"use strict";

// Saran: anyone the feature is released to sends a suggestion from the menu,
// with up to 5 photos. The photos and a saran.txt go to Drive, in
//   GOOGLE_DRIVE_ROOT_FOLDER_ID / SARAN / <Bulan Tahun> / <tanggal jam KODE>
// and the text is kept in hepi_saran. Super codes (HPSAM, HPELS) read every
// saran on the same page, get a push for each new one, and tell the sender
// what happens with it (Dibaca, Dikerjakan or Ditolak, with an answer).

const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const drive = require("./drive");
const extraDb = require("./extraDb");
const postPhotos = require("./postPhotos");
const push = require("./push");
const { SUPER_CODES } = require("./config");

const TABLE = extraDb.TABLES.saran.table;
const FOLDER_NAME = "SARAN";
const MAX_PHOTOS = postPhotos.MAX_PHOTOS;
const MAX_ISI = 3000;
const MINE_LIMIT = 50;
const ALL_LIMIT = 200;
const MAX_BALASAN = 1000;
const COLUMNS = "id, agent_code, agent_name, isi, folder_id, photo_ids, created_at, status, balasan, handled_by, handled_at";
// No status yet: new.
const STATUS = { dibaca: "Dibaca", dikerjakan: "Dikerjakan", ditolak: "Ditolak" };

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function codeOf(agent) {
  return String((agent && agent.kode) || "").toUpperCase().trim();
}

function canUse(agent) {
  return agents.featureVisible("saran", agent) && extraDb.enabled();
}

// SUPER_CODES read every saran (and get its push) whether or not the new
// menu (FEATURE_NAV) is on: Saran has its own switch.
function canReadAll(agent) {
  return canUse(agent) && SUPER_CODES.indexOf(codeOf(agent)) >= 0;
}

function rowToSaran(row) {
  return {
    id: Number(row.id),
    kode: String(row.agent_code || ""),
    nama: String(row.agent_name || ""),
    isi: String(row.isi || ""),
    folderId: String(row.folder_id || ""),
    fotoIds: postPhotos.parseIds(row.photo_ids),
    createdAt: db.fromDbDateTime(row.created_at),
    status: String(row.status || ""),
    balasan: String(row.balasan || ""),
    handledBy: String(row.handled_by || ""),
    handledAt: db.fromDbDateTime(row.handled_at)
  };
}

async function loadAgent(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (!canUse(agent)) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  return agent;
}

// The page: the agent's own saran, and for super codes every saran.
async function list(agentCode) {
  const agent = await loadAgent(agentCode);
  const kode = codeOf(agent);
  const pool = extraDb.getPool();
  const [mine] = await pool.query(
    "SELECT " + COLUMNS + " FROM " + TABLE + " WHERE agent_code = ? ORDER BY created_at DESC, id DESC LIMIT " + MINE_LIMIT,
    [kode]
  );
  const out = {
    nama: agent.nama || kode,
    maxPhotos: MAX_PHOTOS,
    maxIsi: MAX_ISI,
    maxBalasan: MAX_BALASAN,
    statuses: STATUS,
    canReadAll: canReadAll(agent),
    mine: mine.map(rowToSaran)
  };
  if (out.canReadAll) {
    const [all] = await pool.query(
      "SELECT " + COLUMNS + " FROM " + TABLE + " ORDER BY created_at DESC, id DESC LIMIT " + ALL_LIMIT
    );
    out.all = all.map(rowToSaran);
  }
  return out;
}

function textFileFor(agent, now, isi, count) {
  const p = dates.partsInTz(now);
  const two = (n) => (n < 10 ? "0" : "") + n;
  return "Saran dari: " + (agent.nama || codeOf(agent)) + " (" + codeOf(agent) + ")\n"
    + "Dikirim: " + dates.ymd(now) + " " + two(p.hour) + ":" + two(p.minute) + " WIB\n"
    + "Foto: " + count + "\n\n"
    + isi + "\n";
}

async function uploadToDrive(agent, now, isi, photos) {
  const folderId = await postPhotos.createFolder(FOLDER_NAME, codeOf(agent), now);
  const ids = await postPhotos.uploadPhotos(folderId, photos);
  await drive.uploadFile(folderId, "saran.txt", "text/plain", Buffer.from(textFileFor(agent, now, isi, photos.length), "utf8"));
  return { folderId, ids };
}

async function submit(agentCode, fields, files) {
  const agent = await loadAgent(agentCode);
  const isi = postPhotos.cleanText(fields && fields.isi);
  if (!isi) throw httpError(400, "Tulis saran kamu dulu.");
  if (isi.length > MAX_ISI) throw httpError(400, "Saran terlalu panjang (maksimal " + MAX_ISI + " karakter).");
  const photos = postPhotos.photosFrom(files);
  const now = new Date();
  // Photos go to Drive first; the saran is saved only once they are there.
  const stored = photos.length ? await uploadToDrive(agent, now, isi, photos) : { folderId: "", ids: [] };
  const kode = codeOf(agent);
  const nama = String(agent.nama || kode).slice(0, 160);
  const [result] = await extraDb.getPool().query(
    "INSERT INTO " + TABLE + " (agent_code, agent_name, isi, folder_id, photo_ids, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [kode, nama, isi, stored.folderId, JSON.stringify(stored.ids), db.toDbDateTime(now)]
  );

  // Best-effort: the saran is saved whether or not a push arrives.
  const preview = isi.replace(/\s+/g, " ");
  const body = nama + ": " + (preview.length > 100 ? preview.slice(0, 97) + "..." : preview)
    + (photos.length ? " (" + photos.length + " foto)" : "");
  SUPER_CODES.filter((code) => code !== kode).forEach((code) => {
    push.notifyAgent(code, { title: "Saran baru", body, url: "/saran" }).catch(() => {});
  });

  return {
    ok: true,
    saran: {
      id: Number(result.insertId),
      kode,
      nama,
      isi,
      folderId: stored.folderId,
      fotoIds: stored.ids,
      createdAt: now.toISOString()
    }
  };
}

// Super codes set what happens with a saran. The sender sees it on the page
// and gets a push.
async function setStatus(agentCode, body) {
  const agent = await loadAgent(agentCode);
  if (!canReadAll(agent)) throw httpError(403, "Hanya HPSAM dan HPELS yang bisa mengubah status saran.");
  body = body || {};
  const id = Number(body.id);
  if (!Number.isSafeInteger(id) || id < 1) throw httpError(400, "Saran tidak valid.");
  const status = String(body.status || "");
  if (!Object.prototype.hasOwnProperty.call(STATUS, status)) throw httpError(400, "Pilih status saran.");
  const balasan = postPhotos.cleanText(body.balasan);
  if (balasan.length > MAX_BALASAN) throw httpError(400, "Balasan terlalu panjang (maksimal " + MAX_BALASAN + " karakter).");
  const pool = extraDb.getPool();
  const [rows] = await pool.query("SELECT " + COLUMNS + " FROM " + TABLE + " WHERE id = ?", [id]);
  if (!rows.length) throw httpError(404, "Saran tidak ditemukan.");
  const before = rowToSaran(rows[0]);
  const kode = codeOf(agent);
  const changed = before.status !== status || before.balasan !== balasan;
  if (changed) {
    await pool.query("UPDATE " + TABLE + " SET status = ?, balasan = ?, handled_by = ?, handled_at = ? WHERE id = ?", [status, balasan || null, kode, db.nowDb(), id]);
    if (before.kode !== kode) {
      const answer = balasan.replace(/\s+/g, " ");
      push.notifyAgent(before.kode, {
        title: "Saran kamu: " + STATUS[status],
        body: answer ? (answer.length > 120 ? answer.slice(0, 117) + "..." : answer) : before.isi.replace(/\s+/g, " ").slice(0, 100),
        url: "/saran"
      }).catch(() => {});
    }
  }
  const [after] = await pool.query("SELECT " + COLUMNS + " FROM " + TABLE + " WHERE id = ?", [id]);
  return { ok: true, saran: rowToSaran(after[0]) };
}

module.exports = {
  MAX_PHOTOS,
  MAX_ISI,
  canUse,
  canReadAll,
  list,
  submit,
  setStatus
};
