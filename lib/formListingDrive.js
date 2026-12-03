"use strict";

// Private Drive layout for Form Listing uploads:
//
//   FORM_LISTING_ROOT_FOLDER_ID / <KODE> / <Bulan Tahun> / <submission> / ...
//
// The root sits outside the shared listing root, so nothing is inherited from
// it. Each <KODE> folder is shared (reader, no invitation email) with that
// agent's Data Agen emails, and only while the agent is active. The root is
// shared with active admin/adminkantor so the "Lihat folder di Drive" button
// on the review page works (FORM_LISTING_SHARE_REVIEWERS=off turns that off).
// Syncing a folder also removes "anyone with the link", domain-wide and any
// other user access that is not in that list. The owner and the Google
// account the app runs as are never touched.

const drive = require("./drive");
const dates = require("./dates");
const agents = require("./agents");
const supportDb = require("./supportDb");
const { FORM_LISTING_ROOT_FOLDER_ID, FORM_LISTING_SHARE_REVIEWERS } = require("./config");

const FOLDER_MIME = "application/vnd.google-apps.folder";
const PROTECTED_ROLES = new Set(["owner", "organizer", "fileOrganizer"]);
const RUN_HOUR = 3;

let selfEmailPromise = null;
let lastDailyRun = "";
let dailyRunning = null;

function enabled() {
  return !!FORM_LISTING_ROOT_FOLDER_ID;
}

function rootId() {
  if (!enabled()) throw new Error("FORM_LISTING_ROOT_FOLDER_ID is not set.");
  return FORM_LISTING_ROOT_FOLDER_ID;
}

function errorMessage(err) {
  if (!err) return "unknown error";
  const apiMessage = err.errors && err.errors[0] && err.errors[0].message;
  return String(apiMessage || err.message || err);
}

function normalizeEmails(list) {
  const out = new Set();
  (list || []).forEach((value) => {
    const email = String(value || "").toLowerCase().trim();
    if (email && email.includes("@")) out.add(email);
  });
  return out;
}

async function selfEmail() {
  if (!selfEmailPromise) {
    selfEmailPromise = drive.getSelfEmail().catch((err) => {
      selfEmailPromise = null;
      throw err;
    });
  }
  return selfEmailPromise;
}

function reviewerEmails(agentMap) {
  if (!FORM_LISTING_SHARE_REVIEWERS) return [];
  const list = [];
  Object.keys(agentMap || {}).forEach((kode) => {
    const agent = agentMap[kode];
    if (agents.isAgentActive(agent) && agents.isListingEditor(agent)) {
      list.push.apply(list, agent.emails || []);
    }
  });
  return list;
}

function agentEmails(agent) {
  return agent && agents.isAgentActive(agent) ? (agent.emails || []) : [];
}

// desired: must have at least reader access (added when missing).
// keep: may stay if already there, but is never added (reviewers inherit the
// root, the app's own account).
async function syncFolderPermissions(folderId, desiredEmails, keepEmails) {
  const desired = normalizeEmails(desiredEmails);
  const keep = normalizeEmails(keepEmails);
  const result = { added: [], removed: [], warnings: [] };
  const present = new Set();
  const perms = await drive.listPermissions(folderId);

  for (const perm of perms) {
    const email = String(perm.emailAddress || "").toLowerCase().trim();
    if (PROTECTED_ROLES.has(perm.role)) {
      if (email) present.add(email);
      continue;
    }
    if (perm.type === "user") {
      if (desired.has(email) || keep.has(email)) {
        present.add(email);
        continue;
      }
      try {
        await drive.deletePermission(folderId, perm.id);
        result.removed.push(email || perm.id);
      } catch (err) {
        result.warnings.push("Gagal mencabut akses " + (email || perm.id) + ": " + errorMessage(err));
      }
    } else if (perm.type === "anyone" || perm.type === "domain") {
      const label = perm.type === "anyone" ? "siapa saja yang punya link" : "domain " + (perm.domain || "");
      try {
        await drive.deletePermission(folderId, perm.id);
        result.removed.push(label);
      } catch (err) {
        result.warnings.push("Gagal mencabut akses " + label + ": " + errorMessage(err));
      }
    } else {
      result.warnings.push("Grup " + (email || perm.id) + " masih punya akses; hapus manual di Drive jika tidak perlu.");
    }
  }

  for (const email of desired) {
    if (present.has(email)) continue;
    try {
      await drive.shareWithUser(folderId, email, "reader");
      result.added.push(email);
    } catch (err) {
      result.warnings.push("Gagal membagikan ke " + email + ": " + errorMessage(err));
    }
  }
  return result;
}

async function syncRoot(agentMap) {
  const self = await selfEmail();
  return syncFolderPermissions(rootId(), reviewerEmails(agentMap), [self]);
}

async function syncAgentFolder(folderId, kode, agentMap) {
  const self = await selfEmail();
  const agent = agentMap[String(kode || "").toUpperCase().trim()];
  return syncFolderPermissions(folderId, agentEmails(agent), reviewerEmails(agentMap).concat([self]));
}

async function findAgentFolder(kode) {
  return drive.findChildFolder(rootId(), String(kode || "").toUpperCase().trim());
}

// Returns the agent's folder, creating and sharing it the first time. A
// failed share does not block the upload; the daily sync retries it.
async function ensureAgentFolder(kode, log) {
  const name = String(kode || "").toUpperCase().trim();
  if (!name) throw new Error("Kode agen kosong.");
  const existing = await findAgentFolder(name);
  if (existing) return existing;
  const created = await drive.createFolder(rootId(), name);
  try {
    const agentMap = await agents.getAgentDataFromSheet();
    const sync = await syncAgentFolder(created.id, name, agentMap);
    if (sync.warnings.length && log) log.warn({ kode: name, warnings: sync.warnings }, "Form Listing folder share warnings");
  } catch (err) {
    if (log) log.warn({ kode: name, err: errorMessage(err) }, "Form Listing folder share failed");
  }
  return created;
}

async function monthFolderFor(kode, monthName, log) {
  const agentFolder = await ensureAgentFolder(kode, log);
  return drive.getOrCreateChildFolder(agentFolder.id, monthName || dates.currentBulanTahunFolderName());
}

function addResult(summary, label, result) {
  if (!result) return;
  result.added.forEach((email) => summary.added.push(label + ": " + email));
  result.removed.forEach((email) => summary.removed.push(label + ": " + email));
  result.warnings.forEach((text) => summary.warnings.push(label + ": " + text));
}

function emptySummary() {
  return { folders: 0, added: [], removed: [], warnings: [] };
}

// After a Kelola Agen change: the root (reviewer list may have changed) and
// that agent's own folder.
async function syncAfterAgentChange(kode) {
  if (!enabled()) return null;
  const agentMap = await agents.getAgentDataFromSheet(true);
  const summary = emptySummary();
  addResult(summary, "Root", await syncRoot(agentMap));
  const folder = await findAgentFolder(kode);
  if (folder) {
    summary.folders = 1;
    addResult(summary, String(kode).toUpperCase(), await syncAgentFolder(folder.id, kode, agentMap));
  }
  return summary;
}

// Every folder directly under the root. Folders whose name is not an agent
// code keep only the reviewers and the app's own account.
async function syncAll() {
  const agentMap = await agents.getAgentDataFromSheet(true);
  const summary = emptySummary();
  addResult(summary, "Root", await syncRoot(agentMap));
  const children = await drive.listChildren(rootId());
  for (const child of children) {
    if (child.mimeType !== FOLDER_MIME) {
      summary.warnings.push("Root: file \"" + child.name + "\" ada langsung di root, tidak disinkronkan.");
      continue;
    }
    summary.folders++;
    const kode = String(child.name || "").toUpperCase().trim();
    try {
      addResult(summary, kode, await syncAgentFolder(child.id, kode, agentMap));
    } catch (err) {
      summary.warnings.push(kode + ": " + errorMessage(err));
    }
  }
  return summary;
}

// Daily reconcile from the 10-minute cron during the 03:00 WIB hour. This
// also catches Data Agen changes made outside Kelola Agen (phpMyAdmin or the
// sheet).
async function handleCron(now, log) {
  if (!enabled()) return { skipped: true, reason: "private_root_not_set" };
  const current = now instanceof Date ? now : new Date();
  const today = dates.ymd(current);
  if (dates.partsInTz(current).hour !== RUN_HOUR) return { skipped: true, reason: "outside_sync_time" };
  if (lastDailyRun === today) return { skipped: true, reason: "already_ran_today" };
  if (dailyRunning) return { skipped: true, reason: "already_running" };
  dailyRunning = (async () => {
    // Only the first app process to get here runs it; a failed run gives
    // the claim back so the next cron call in this hour tries again.
    if (!(await supportDb.claimRun("form-listing-drive-sync", today))) {
      lastDailyRun = today;
      return { skipped: true, reason: "ran_in_other_process" };
    }
    let summary;
    try {
      summary = await syncAll();
    } catch (err) {
      await supportDb.releaseRun("form-listing-drive-sync", today).catch(() => {});
      if (log) log.error({ err: errorMessage(err) }, "Form Listing Drive sync failed");
      return { ok: false, error: "Form Listing Drive sync failed" };
    }
    lastDailyRun = today;
    if (summary.warnings.length && log) log.warn({ warnings: summary.warnings }, "Form Listing Drive sync warnings");
    return {
      ok: true,
      folders: summary.folders,
      added: summary.added.length,
      removed: summary.removed.length,
      warnings: summary.warnings.length
    };
  })().finally(() => {
    dailyRunning = null;
  });
  return dailyRunning;
}

module.exports = {
  enabled,
  rootId,
  monthFolderFor,
  ensureAgentFolder,
  findAgentFolder,
  syncFolderPermissions,
  syncAgentFolder,
  syncRoot,
  syncAll,
  syncAfterAgentChange,
  handleCron,
  reviewerEmails,
  errorMessage
};
