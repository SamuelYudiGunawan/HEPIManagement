"use strict";

// Pemilik: the owner's name and phone for a listing, and the commission agreed
// with them. Only the listing's own agent sees or changes them (not admins, not HPSAM). They are given on
// Tambah Listing (stored against the submission, ref_type "form") and move
// to the listing when Input Listing saves it from that submission (ref_type
// "listing"). Older listings are completed on the Pemilik page. The owner
// stays with the listing if it is moved to another agent.

const agents = require("./agents");
const access = require("./access");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");
const formListing = require("./formListing");

const TABLE = extraDb.TABLES.owners.table;
const MAX_NAME = 160;
const MAX_KOMISI = 60;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function codeOf(agent) {
  return String((agent && agent.kode) || "").toUpperCase().trim();
}

function canUse(agent) {
  return access.featuresFor(agent).pemilik === true;
}

async function requireUser(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (!canUse(agent)) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  return agent;
}

// Owner fields from a form or request body. All optional; throws 400 on a
// name that is too long or a phone that is not a phone number. komisi is free
// text ("3%", "Rp 25 jt") and stays undefined when a page that was opened
// before the field existed does not send it.
function readOwnerFields(source) {
  source = source || {};
  const name = String(source.ownerName || "").replace(/\s+/g, " ").trim();
  const hp = String(source.ownerHp || "").replace(/\s+/g, " ").trim();
  if (name.length > MAX_NAME) throw httpError(400, "Nama pemilik maksimal " + MAX_NAME + " karakter.");
  if (hp) {
    if (!/^[+0-9 ().-]+$/.test(hp)) throw httpError(400, "No HP pemilik hanya boleh angka.");
    const digits = hp.replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 15) throw httpError(400, "No HP pemilik harus 8-15 angka.");
  }
  const komisi = source.komisi === undefined ? undefined : String(source.komisi || "").replace(/\s+/g, " ").trim();
  if (komisi && komisi.length > MAX_KOMISI) throw httpError(400, "Komisi maksimal " + MAX_KOMISI + " karakter.");
  return { ownerName: name, ownerHp: hp, komisi };
}

function hasOwner(owner) {
  return !!(owner && (owner.ownerName || owner.ownerHp || owner.komisi));
}

async function readOwners(refType, ids) {
  const list = Array.from(new Set((ids || []).filter((id) => ID_RE.test(String(id || "")))));
  const out = {};
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    const [rows] = await extraDb.getPool().query(
      "SELECT ref_id, owner_name, owner_hp, komisi, updated_at FROM " + TABLE
        + " WHERE ref_type = ? AND ref_id IN (" + chunk.map(() => "?").join(", ") + ")",
      [refType].concat(chunk)
    );
    rows.forEach((row) => {
      out[row.ref_id] = {
        ownerName: String(row.owner_name || ""),
        ownerHp: String(row.owner_hp || ""),
        komisi: String(row.komisi || ""),
        updatedAt: db.fromDbDateTime(row.updated_at)
      };
    });
  }
  return out;
}

// Saves, or clears when every field is empty.
async function writeOwner(refType, refId, owner, byCode) {
  if (!hasOwner(owner)) {
    await extraDb.getPool().query("DELETE FROM " + TABLE + " WHERE ref_type = ? AND ref_id = ?", [refType, refId]);
    return;
  }
  await extraDb.getPool().query(
    "INSERT INTO " + TABLE + " (ref_type, ref_id, owner_name, owner_hp, komisi, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      + " ON DUPLICATE KEY UPDATE owner_name = VALUES(owner_name), owner_hp = VALUES(owner_hp), komisi = VALUES(komisi),"
      + " updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)",
    [refType, refId, owner.ownerName, owner.ownerHp, owner.komisi || null, byCode, db.nowDb()]
  );
}

function myListings(all, kode) {
  return (all || []).filter((item) => String(item.kodeAgen || "").toUpperCase() === kode);
}

async function ownsListing(kode, fileId) {
  const all = await listings.getListings();
  return myListings(all, kode).some((item) => item.fileId === fileId);
}

async function ownsForm(kode, formId) {
  const rows = await formListing.listRows(kode);
  return rows.some((row) => row.fileId === formId);
}

// The Pemilik page: the agent's listings with their owners, and Tambah
// Listing submissions that are not listings yet.
async function listForAgent(agentCode) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const [all, forms] = await Promise.all([listings.getListings(), formListing.listRows(kode)]);
  const mine = myListings(all, kode);
  const waiting = forms.filter((row) => row.status !== "selesai");
  const [listingOwners, formOwners] = await Promise.all([
    readOwners("listing", mine.map((item) => item.fileId)),
    readOwners("form", waiting.map((row) => row.fileId))
  ]);
  const empty = { ownerName: "", ownerHp: "", komisi: "", updatedAt: "" };
  return {
    listings: mine
      .map((item) => Object.assign({
        type: "listing",
        id: item.fileId,
        fileName: item.fileName,
        area: item.area,
        tipe: item.tipe,
        kategori: item.kategori,
        harga: item.harga,
        sold: item.sold,
        thumbnail: item.thumbnail,
        dateCreated: item.dateCreated
      }, listingOwners[item.fileId] || empty))
      .sort((a, b) => (Number(b.dateCreated) || 0) - (Number(a.dateCreated) || 0)),
    forms: waiting.map((row) => Object.assign({
      type: "form",
      id: row.fileId,
      judul: row.judul,
      tanggal: row.tanggal,
      status: row.status
    }, formOwners[row.fileId] || empty))
  };
}

async function save(agentCode, body) {
  const agent = await requireUser(agentCode);
  body = body || {};
  const type = String(body.type || "");
  const id = String(body.id || "");
  if ((type !== "listing" && type !== "form") || !ID_RE.test(id)) throw httpError(400, "Data tidak valid.");
  const owner = readOwnerFields(body);
  const kode = codeOf(agent);
  const owns = type === "listing" ? await ownsListing(kode, id) : await ownsForm(kode, id);
  if (!owns) throw httpError(403, type === "listing" ? "Bukan listing kamu." : "Bukan submission kamu.");
  if (owner.komisi === undefined) {
    const before = (await readOwners(type, [id]))[id];
    owner.komisi = before ? before.komisi : "";
  }
  await writeOwner(type, id, owner, kode);
  return { ok: true, ownerName: owner.ownerName, ownerHp: owner.ownerHp, komisi: owner.komisi };
}

// Tambah Listing: the owner of a submission the agent just sent.
async function saveForNewForm(agent, formId, owner) {
  if (!hasOwner(owner) || !extraDb.enabled() || !canUse(agent) || !ID_RE.test(String(formId || ""))) return false;
  await writeOwner("form", formId, owner, codeOf(agent));
  return true;
}

// Tambah Listing's own list, with each submission's owner for the edit form.
async function attachToForms(agentCode, rows) {
  if (!extraDb.enabled() || !Array.isArray(rows) || !rows.length) return rows;
  const agent = await agents.requireAgent(agentCode);
  if (!canUse(agent)) return rows;
  const found = await readOwners("form", rows.map((row) => row.fileId));
  rows.forEach((row) => {
    const owner = found[row.fileId];
    row.ownerName = owner ? owner.ownerName : "";
    row.ownerHp = owner ? owner.ownerHp : "";
    row.komisi = owner ? owner.komisi : "";
  });
  return rows;
}

// Input Listing saved a listing from a submission: the owner moves with it.
async function moveFormToListing(formId, listingFileId) {
  if (!extraDb.enabled() || !ID_RE.test(String(formId || "")) || !ID_RE.test(String(listingFileId || ""))) return false;
  const found = await readOwners("form", [formId]);
  const owner = found[formId];
  if (!owner) return false;
  await writeOwner("listing", listingFileId, owner, "");
  await extraDb.getPool().query("DELETE FROM " + TABLE + " WHERE ref_type = 'form' AND ref_id = ?", [formId]);
  return true;
}

// A listing was taken down: its owner's details go with it.
async function forgetListing(fileId) {
  if (!extraDb.enabled() || !ID_RE.test(String(fileId || ""))) return;
  await extraDb.getPool().query("DELETE FROM " + TABLE + " WHERE ref_type = 'listing' AND ref_id = ?", [fileId]);
}

module.exports = {
  canUse,
  readOwnerFields,
  hasOwner,
  listForAgent,
  save,
  saveForNewForm,
  attachToForms,
  moveFormToListing,
  forgetListing
};
