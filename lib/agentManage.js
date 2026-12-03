"use strict";

// Kelola Agen: list, add and edit agents (MySQL only).

const agents = require("./agents");
const agentDb = require("./agentDb");
const appDb = require("./appDb");
const db = require("./db");
const listings = require("./listings");
const formListingDrive = require("./formListingDrive");
const { normalizePhone_ } = require("./parser");
const { badRequest } = require("./textLimit");
const { writeMutex } = require("./lock");
const { DB_SIZE_ALERT_MB } = require("./config");

const BASE_STATUSES = ["agen", "admin", "adminkantor"];
const CODE_RE = /^[A-Z0-9]{2,32}$/;
const STATUS_RE = /^[a-z][a-z0-9 _-]{0,31}$/;
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const MAX_EMAILS = 5;

function requireMysql() {
  if (!appDb.enabled()) {
    const err = new Error("Kelola Agen aktif setelah data dipindahkan ke MySQL (APP_DATA_STORAGE=mysql).");
    err.statusCode = 409;
    throw err;
  }
}

function publicAgent(agent) {
  return {
    kode: agent.kode,
    nama: agent.nama,
    status: agent.status,
    hp: agent.hp,
    emails: agent.emails || [],
    active: agents.isAgentActive(agent),
    updatedAt: agent.updatedAt || ""
  };
}

async function listForManager(agentCode) {
  await agents.requireAgentManager(agentCode);
  requireMysql();
  const map = await agents.getAgentDataFromSheet(true);
  const list = Object.keys(map).map((kode) => publicAgent(map[kode]))
    .sort((a, b) => a.kode.localeCompare(b.kode));
  const statuses = Array.from(new Set(BASE_STATUSES.concat(list.map((a) => a.status).filter(Boolean)))).sort();
  let database = null;
  try {
    const size = await db.databaseSize();
    database = {
      totalBytes: size.totalBytes,
      alertBytes: DB_SIZE_ALERT_MB * 1024 * 1024,
      tables: size.tables
    };
  } catch (e) {
    database = null;
  }
  return { agents: list, statuses, database };
}

function normalizeInput(input, isNew) {
  input = input || {};
  const kode = String(input.kode || "").toUpperCase().trim();
  if (!CODE_RE.test(kode)) throw badRequest("Kode agen harus 2–32 huruf/angka tanpa spasi.");

  const nama = String(input.nama || "").replace(/\s+/g, " ").trim();
  if (!nama) throw badRequest("Nama agen wajib diisi.");
  if (nama.length > 160) throw badRequest("Nama agen maksimal 160 karakter.");

  const status = String(input.status || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (status && !STATUS_RE.test(status)) throw badRequest("Status tidak valid.");

  const hpRaw = String(input.hp || "").trim();
  const hp = hpRaw ? normalizePhone_(hpRaw) : "";
  if (hpRaw && !/^\+?\d{8,20}$/.test(String(hp))) throw badRequest("Nomor HP tidak valid.");

  const emails = Array.from(new Set(agentDb.splitEmails(Array.isArray(input.emails) ? input.emails.join(",") : input.emails)));
  if (emails.length > MAX_EMAILS) throw badRequest("Maksimal " + MAX_EMAILS + " email login per agen.");
  emails.forEach((email) => {
    if (!EMAIL_RE.test(email) || email.length > 190) throw badRequest("Email tidak valid: " + email);
  });

  const active = input.active === false || input.active === "false" || input.active === "tidak" ? "tidak" : "ya";
  return { kode, nama, status, hp: String(hp || ""), emails, active, isNew: !!isNew };
}

async function save(actorCode, input) {
  const actor = await agents.requireAgentManager(actorCode);
  requireMysql();
  const agent = normalizeInput(input, input && input.isNew);

  const result = await writeMutex.run(async () => {
    const map = await agents.getAgentDataFromSheet(true);

    if (agent.kode === actor.kode && agent.active === "tidak") {
      throw badRequest("Anda tidak bisa menonaktifkan akun Anda sendiri.");
    }
    const emailOwner = {};
    Object.keys(map).forEach((kode) => {
      if (kode === agent.kode) return;
      (map[kode].emails || []).forEach((email) => { emailOwner[email] = kode; });
    });
    const taken = agent.emails.find((email) => emailOwner[email]);
    if (taken) throw badRequest("Email " + taken + " sudah dipakai agen " + emailOwner[taken] + ".");

    const before = map[agent.kode] || null;
    let result;
    if (agent.isNew) {
      result = await agentDb.createAgent(actor.kode, agent);
    } else {
      result = await agentDb.updateAgent(actor.kode, agent);
    }

    // Agent names and active flags decide which listings are visible and
    // who may log in, so both caches must reload right away.
    agents.invalidateAgents();
    listings.invalidateListings();
    const renamed = !!before && (String(before.nama || "") !== agent.nama || String(before.hp || "") !== agent.hp);
    return {
      ok: true,
      created: !!result.created,
      changed: result.created || !!result.changed,
      listingIdentities: renamed ? [before.nama, agent.kode] : null
    };
  });

  // A new name or phone number is copied onto the agent's listings (they
  // store both). The agent data is already saved; a failure here is shown
  // as a warning; the weekly Drive scan repairs rows whose agent name is no
  // longer known.
  const listingIdentities = result.listingIdentities;
  delete result.listingIdentities;
  if (listingIdentities) {
    try {
      result.listingsUpdated = await listings.updateAgentOnListings(listingIdentities, agent.nama, agent.hp);
    } catch (err) {
      result.listingWarning = "Nama/HP agen di listing belum diperbarui (" + (err.message || String(err)) + "). Pemindaian mingguan (Minggu 02:00 WIB) akan memperbaikinya.";
    }
  }

  // Emails, status and the active flag decide who may open this agent's
  // private Form Listing folder (and the root, for admin/adminkantor). Runs
  // after the database write so Drive slowness never holds the write lock.
  if (result.changed && formListingDrive.enabled()) {
    try {
      const sync = await formListingDrive.syncAfterAgentChange(agent.kode);
      result.driveWarnings = (sync && sync.warnings) || [];
    } catch (err) {
      result.driveWarnings = ["Akses folder Form Listing di Drive belum diperbarui ("
        + formListingDrive.errorMessage(err) + "). Sinkronisasi harian pukul 03:00 WIB akan mencoba lagi."];
    }
  }
  return result;
}

async function audit(actorCode, agentCode) {
  await agents.requireAgentManager(actorCode);
  requireMysql();
  const kode = String(agentCode || "").toUpperCase().trim();
  return { entries: await agentDb.listAudit(kode || "", 50) };
}

module.exports = { listForManager, save, audit };
