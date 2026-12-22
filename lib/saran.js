"use strict";

// Saran: anyone the feature is released to sends a suggestion from the menu,
// with up to 5 photos. The photos and a saran.txt go to Drive, in
//   GOOGLE_DRIVE_ROOT_FOLDER_ID / SARAN / <Bulan Tahun> / <tanggal jam KODE>
// and the text is kept in hepi_saran. Super codes (HPSAM, HPELS) read every
// saran on the same page and get a push for each new one.

const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const drive = require("./drive");
const extraDb = require("./extraDb");
const push = require("./push");
const { isRasterImageMime } = require("./imageTypes");
const { ROOT_FOLDER_ID, SUPER_CODES } = require("./config");

const TABLE = extraDb.TABLES.saran.table;
const FOLDER_NAME = "SARAN";
const MAX_PHOTOS = 5;
const MAX_ISI = 3000;
const MINE_LIMIT = 50;
const ALL_LIMIT = 200;
const COLUMNS = "id, agent_code, agent_name, isi, folder_id, photo_ids, created_at";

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

// Text as typed, without control characters other than line breaks and tabs.
function cleanIsi(value) {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
}

// foto1..foto5 from the form; a sixth means too many.
function photosFrom(files) {
  const list = [];
  for (let i = 1; i <= MAX_PHOTOS + 1; i++) {
    const buf = files && files["foto" + i];
    if (buf && buf.length) list.push({ buf, mime: String(files["foto" + i + "Mime"] || "image/jpeg").split(";")[0] || "image/jpeg" });
  }
  if (list.length > MAX_PHOTOS) throw httpError(400, "Maksimal " + MAX_PHOTOS + " foto.");
  list.forEach((p) => {
    if (!isRasterImageMime(p.mime)) throw httpError(400, "Foto harus berupa gambar (JPG, PNG, WEBP atau HEIC).");
  });
  return list;
}

function extFromMime(mime) {
  const m = String(mime || "").toLowerCase();
  if (m.indexOf("png") >= 0) return "png";
  if (m.indexOf("webp") >= 0) return "webp";
  if (m.indexOf("heic") >= 0) return "heic";
  if (m.indexOf("heif") >= 0) return "heif";
  return "jpg";
}

function parseIds(value) {
  try {
    const ids = JSON.parse(String(value || "[]"));
    return Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
  } catch (e) {
    return [];
  }
}

function rowToSaran(row) {
  return {
    id: Number(row.id),
    kode: String(row.agent_code || ""),
    nama: String(row.agent_name || ""),
    isi: String(row.isi || ""),
    folderId: String(row.folder_id || ""),
    fotoIds: parseIds(row.photo_ids),
    createdAt: db.fromDbDateTime(row.created_at)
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

// "2026-12-22 14.05 HPSAM": sorts by time in Drive and says who sent it.
function folderNameFor(agent, now) {
  const p = dates.partsInTz(now);
  const two = (n) => (n < 10 ? "0" : "") + n;
  return dates.ymd(now) + " " + two(p.hour) + "." + two(p.minute) + " " + codeOf(agent);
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
  if (!ROOT_FOLDER_ID) throw httpError(503, "Folder Drive untuk foto belum diatur. Hubungi admin.");
  const root = await drive.getOrCreateChildFolder(ROOT_FOLDER_ID, FOLDER_NAME);
  const month = await drive.getOrCreateChildFolder(root.id, dates.currentBulanTahunFolderName());
  const folder = await drive.createUniqueListingFolder(month.id, folderNameFor(agent, now));
  // Side by side, so five photos take about as long as one. Shared by link
  // like revision photos, so the page can show them.
  const ids = await Promise.all(photos.map(async (photo, i) => {
    const file = await drive.uploadFile(folder.id, "foto" + (i + 1) + "." + extFromMime(photo.mime), photo.mime, photo.buf);
    await drive.shareAnyoneReader(file.id);
    return file.id;
  }));
  await drive.uploadFile(folder.id, "saran.txt", "text/plain", Buffer.from(textFileFor(agent, now, isi, photos.length), "utf8"));
  return { folderId: folder.id, ids };
}

async function submit(agentCode, fields, files) {
  const agent = await loadAgent(agentCode);
  const isi = cleanIsi(fields && fields.isi);
  if (!isi) throw httpError(400, "Tulis saran kamu dulu.");
  if (isi.length > MAX_ISI) throw httpError(400, "Saran terlalu panjang (maksimal " + MAX_ISI + " karakter).");
  const photos = photosFrom(files);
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

module.exports = {
  MAX_PHOTOS,
  MAX_ISI,
  canUse,
  canReadAll,
  list,
  submit
};
