"use strict";

// Favorit (FEATURE_FAVORIT): listings an agent keeps for themself, to find
// them again and to compare them. Any listing on Cari Listing can be kept,
// also another agent's. Nobody else sees the list, and the listing's agent
// is not told.

const access = require("./access");
const agents = require("./agents");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");

const TABLE = extraDb.TABLES.favorites.table;
const MAX_FAVORITES = 200;
const FILE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// What the page shows and compares.
const FIELDS = [
  "fileId", "area", "tipe", "kategori", "harga", "hargaPerM2", "luasTanah", "luasBangunan", "kamarTidur",
  "kamarMandi", "hadap", "furnished", "sertifikat", "listrik", "sumberAir", "garasi", "agen", "bulanTahun",
  "sold", "hot", "thumbnail"
];

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

async function requireUser(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (access.featuresFor(agent).favorit !== true) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  return String(agent.kode || "").toUpperCase().trim();
}

async function rowsOf(kode) {
  const [rows] = await extraDb.getPool().query(
    "SELECT file_id FROM " + TABLE + " WHERE agent_code = ? ORDER BY created_at DESC, file_id", [kode]
  );
  return rows.map((row) => String(row.file_id));
}

// Only the IDs: which hearts are filled on Cari Listing.
async function ids(agentCode) {
  return { ids: await rowsOf(await requireUser(agentCode)) };
}

// Newest first. A listing that is no longer on Cari Listing (its agent is
// not active any more) stays in the list as "missing", so it can be removed.
async function list(agentCode) {
  const own = await rowsOf(await requireUser(agentCode));
  const byId = {};
  if (own.length) (await listings.getListings()).forEach((item) => { byId[item.fileId] = item; });
  return {
    max: MAX_FAVORITES,
    items: own.map((fileId) => {
      const item = byId[fileId];
      if (!item) return { fileId, missing: true };
      const out = {};
      FIELDS.forEach((key) => { out[key] = item[key]; });
      return out;
    })
  };
}

async function set(agentCode, body) {
  const kode = await requireUser(agentCode);
  body = body || {};
  const fileId = String(body.fileId || "").trim();
  if (!FILE_ID_RE.test(fileId)) throw httpError(400, "Listing tidak valid.");
  const pool = extraDb.getPool();
  if (body.on !== true) {
    await pool.query("DELETE FROM " + TABLE + " WHERE agent_code = ? AND file_id = ?", [kode, fileId]);
    return { ok: true, on: false };
  }
  if (!(await listings.getListings()).some((item) => item.fileId === fileId)) throw httpError(404, "Listing tidak ditemukan.");
  const own = await rowsOf(kode);
  if (own.indexOf(fileId) < 0) {
    if (own.length >= MAX_FAVORITES) throw httpError(400, "Favorit sudah penuh (" + MAX_FAVORITES + "). Lepas yang lama dulu.");
    await pool.query("INSERT IGNORE INTO " + TABLE + " (agent_code, file_id, created_at) VALUES (?, ?, ?)", [kode, fileId, db.nowDb()]);
  }
  return { ok: true, on: true };
}

// A listing was taken down: it leaves everyone's list.
async function forgetListing(fileId) {
  if (!extraDb.enabled() || !FILE_ID_RE.test(String(fileId || ""))) return;
  await extraDb.getPool().query("DELETE FROM " + TABLE + " WHERE file_id = ?", [fileId]);
}

module.exports = { ids, list, set, forgetListing };
