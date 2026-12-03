"use strict";

// One-time move of existing Form Listing uploads to the private root.
//
//   Old: <listing root>/FORM LISTING/<Bulan Tahun>/<KODE>/<submission>
//   New: FORM_LISTING_ROOT_FOLDER_ID/<KODE>/<Bulan Tahun>/<submission>
//
// Drive keeps folder and file IDs when they move, so the Review Form data
// (MySQL or the sheet) keeps working without edits. Each submission folder is
// moved whole (with its form file and Foto Property), and only then are the
// "anyone with the link" shares removed from the folder and its files: in
// the old place they may also inherit sharing from the listing root, which
// Drive does not let you remove file by file. Afterwards empty old folders
// go to Drive's trash and every agent folder is shared with that agent's
// Data Agen emails. Without --apply it only reports what it would do.
//
// Safe to run again: it continues with whatever is still in the old place,
// and retries link removal that failed after a move (kept in
// data/move-form-listing-state.json). Progress is also written to
// data/move-form-listing.log, which can be opened while the script runs.
//
//   node scripts/move-form-listing-private.js              (dry run)
//   node scripts/move-form-listing-private.js --apply
//   node scripts/move-form-listing-private.js --sync-only --apply

try { require("dotenv").config(); } catch (e) {}

const fs = require("fs");
const path = require("path");
const drive = require("../lib/drive");
const agents = require("../lib/agents");
const db = require("../lib/db");
const config = require("../lib/config");
const formListing = require("../lib/formListing");
const formListingDrive = require("../lib/formListingDrive");

const FOLDER_MIME = "application/vnd.google-apps.folder";
const CONCURRENCY = 8;
const MAX_DEPTH = 3;
const LOG_NAME = "move-form-listing.log";
const STATE_NAME = "move-form-listing-state.json";

function isFolder(item) {
  return item && item.mimeType === FOLDER_MIME;
}

function message(err) {
  return formListingDrive.errorMessage(err);
}

function dataFile(name) {
  return path.join(config.DATA_DIR, name);
}

// Console output of "Run JS Script" only appears when the script ends, so
// every line also goes to data/move-form-listing.log right away.
function log(line) {
  const text = line == null ? "" : String(line);
  console.log(text);
  try {
    if (!fs.existsSync(config.DATA_DIR)) fs.mkdirSync(config.DATA_DIR, { recursive: true });
    fs.appendFileSync(dataFile(LOG_NAME), text + "\n");
  } catch (e) {
    // logging to the file is best effort
  }
}

function loadState() {
  try {
    const state = JSON.parse(fs.readFileSync(dataFile(STATE_NAME), "utf8"));
    return { stripPending: Array.isArray(state.stripPending) ? state.stripPending : [] };
  } catch (e) {
    return { stripPending: [] };
  }
}

function saveState(state) {
  try {
    if (!fs.existsSync(config.DATA_DIR)) fs.mkdirSync(config.DATA_DIR, { recursive: true });
    const file = dataFile(STATE_NAME);
    const tmp = file + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  } catch (e) {
    // state is only needed for a later rerun
  }
}

function minutes(ms) {
  return Math.max(0, Math.round(ms / 60000)) + " menit";
}

async function runPool(items, worker, limit) {
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const index = next++;
      await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit || CONCURRENCY, items.length) }, lane));
}

async function assertOutsideListingRoot(rootId) {
  const listingRoot = config.ROOT_FOLDER_ID;
  if (!listingRoot) throw new Error("GOOGLE_DRIVE_ROOT_FOLDER_ID is not set.");
  if (rootId === listingRoot) {
    throw new Error("FORM_LISTING_ROOT_FOLDER_ID must be a different folder from GOOGLE_DRIVE_ROOT_FOLDER_ID.");
  }
  let current = rootId;
  for (let depth = 0; depth < 20 && current; depth++) {
    const meta = await drive.getFile(current, "id,name,parents,trashed");
    if (meta.trashed) throw new Error("FORM_LISTING_ROOT_FOLDER_ID points to a folder in the trash.");
    const parent = (meta.parents || [])[0];
    if (parent === listingRoot) {
      throw new Error("FORM_LISTING_ROOT_FOLDER_ID is inside the listing root, so it would inherit its sharing. Create it somewhere else.");
    }
    current = parent;
  }
}

async function walkOldTree(oldRootId) {
  const plan = [];
  const loose = [];
  const agentDirs = [];
  const months = await drive.listChildren(oldRootId);
  months.filter((m) => !isFolder(m)).forEach((m) => loose.push("FORM LISTING/" + m.name));
  await runPool(months.filter(isFolder), async (month) => {
    for (const agentFolder of await drive.listChildren(month.id)) {
      const where = "FORM LISTING/" + month.name + "/" + agentFolder.name;
      if (isFolder(agentFolder)) agentDirs.push({ month, agentFolder, where });
      else loose.push(where);
    }
  });
  await runPool(agentDirs, async ({ month, agentFolder, where }) => {
    const kode = String(agentFolder.name || "").toUpperCase().trim();
    for (const item of await drive.listChildrenWithPermissions(agentFolder.id)) {
      if (!isFolder(item)) { loose.push(where + "/" + item.name); continue; }
      plan.push({ id: item.id, name: item.name, kode, monthName: month.name, fromId: agentFolder.id, monthId: month.id });
    }
  });
  plan.sort((a, b) => (a.kode + a.monthName + a.name).localeCompare(b.kode + b.monthName + b.name));
  return { plan, loose };
}

// IDs of submission folders already in the private root.
async function walkNewTree(rootId) {
  const ids = new Set();
  const kodes = new Set();
  const months = [];
  const agentFolders = (await drive.listChildren(rootId)).filter(isFolder);
  agentFolders.forEach((f) => kodes.add(String(f.name || "").toUpperCase().trim()));
  await runPool(agentFolders, async (agentFolder) => {
    (await drive.listChildren(agentFolder.id)).filter(isFolder).forEach((m) => months.push(m));
  });
  await runPool(months, async (month) => {
    (await drive.listChildren(month.id)).forEach((item) => ids.add(item.id));
  });
  return { ids, kodes };
}

function isPublic(perm) {
  return perm && (perm.type === "anyone" || perm.type === "domain");
}

function notFoundError(err) {
  const status = err && (err.code || (err.response && err.response.status));
  return status === 404 || status === "404";
}

// item.permissions comes from the folder listing; when Drive did not include
// it, the permissions are read separately.
async function removePublic(item) {
  const perms = Array.isArray(item.permissions) ? item.permissions : await drive.listPermissions(item.id);
  const publicPerms = perms.filter(isPublic);
  await Promise.all(publicPerms.map((perm) => drive.deletePermission(item.id, perm.id).catch((err) => {
    if (!notFoundError(err)) throw err;
  })));
  return publicPerms.length;
}

// The folder itself and everything in it, at most MAX_DEPTH levels down.
async function stripPublicAccess(folder, depth) {
  const level = depth || 0;
  const [removedHere, children] = await Promise.all([
    removePublic(folder),
    drive.listChildrenWithPermissions(folder.id)
  ]);
  const counts = await Promise.all(children.map((child) => (
    isFolder(child) && level < MAX_DEPTH ? stripPublicAccess(child, level + 1) : removePublic(child)
  )));
  return counts.reduce((sum, n) => sum + n, removedHere);
}

// Agent and month folders are created on first use. Requests for the same
// folder share one promise, so parallel moves never create it twice.
function targetFolders() {
  const agentFolders = new Map();
  const monthFolders = new Map();
  function once(map, key, create) {
    if (!map.has(key)) {
      map.set(key, create().catch((err) => {
        map.delete(key);
        throw err;
      }));
    }
    return map.get(key);
  }
  return function monthFolder(kode, monthName) {
    return once(monthFolders, kode + "|" + monthName, async () => {
      const agentFolder = await once(agentFolders, kode, () => formListingDrive.ensureAgentFolder(kode));
      return drive.getOrCreateChildFolder(agentFolder.id, monthName);
    });
  };
}

function printSharePlan(agentMap, kodes) {
  const reviewers = formListingDrive.reviewerEmails(agentMap);
  log("\nAkses root (admin/adminkantor aktif): " + (reviewers.length ? reviewers.join(", ") : "(tidak ada)"));
  log("Akses per folder agen:");
  Array.from(kodes).sort().forEach((kode) => {
    const agent = agentMap[kode];
    if (!agent) {
      log("  " + kode + ": kode tidak ada di Data Agen, hanya admin/adminkantor yang bisa buka");
      return;
    }
    if (!agents.isAgentActive(agent)) {
      log("  " + kode + ": agen nonaktif, tidak dibagikan");
      return;
    }
    const emails = agent.emails || [];
    log("  " + kode + ": " + (emails.length ? emails.join(", ") : "(belum ada email, hanya lewat website)"));
  });
}

function printSyncSummary(summary) {
  log("\nSinkronisasi akses: " + summary.folders + " folder agen, "
    + summary.added.length + " akses ditambah, " + summary.removed.length + " akses dicabut.");
  summary.added.forEach((line) => log("  + " + line));
  summary.removed.forEach((line) => log("  - " + line));
  summary.warnings.forEach((line) => log("  ! " + line));
}

async function trashIfEmpty(id, failures) {
  try {
    if (!(await drive.listChildren(id)).length) {
      await drive.trashFile(id);
      return 1;
    }
  } catch (err) {
    failures.push("Hapus folder lama " + id + ": " + message(err));
  }
  return 0;
}

async function main(argv) {
  const args = argv || process.argv;
  const apply = args.includes("--apply");
  const syncOnly = args.includes("--sync-only");
  if (args.includes("--help")) {
    console.log("Usage: node scripts/move-form-listing-private.js [--apply] [--sync-only]");
    return;
  }
  const started = Date.now();
  log("\n=== " + new Date(started).toISOString() + " " + (syncOnly ? "sync-only" : "move") + (apply ? " --apply" : " (dry run)") + " ===");
  const rootId = formListingDrive.rootId();
  await assertOutsideListingRoot(rootId);
  log("Akun Google aplikasi: " + await drive.getSelfEmail());
  const rootMeta = await drive.getFile(rootId, "id,name");
  log("Root privat: " + rootMeta.name + " (" + rootId + ")");
  const agentMap = await agents.getAgentDataFromSheet(true);

  if (syncOnly) {
    if (!apply) {
      const { kodes } = await walkNewTree(rootId);
      printSharePlan(agentMap, kodes);
      log("\nDry run. Tambahkan --apply untuk menerapkan akses ini.");
      return;
    }
    printSyncSummary(await formListingDrive.syncAll());
    return;
  }

  log("Membaca folder lama dan root privat...");
  const oldRoot = await drive.findChildFolder(config.ROOT_FOLDER_ID, formListing.FORM_LISTING_FOLDER_NAME);
  const [{ plan, loose }, newTree, rows] = await Promise.all([
    oldRoot ? walkOldTree(oldRoot.id) : Promise.resolve({ plan: [], loose: [] }),
    walkNewTree(rootId),
    formListing.listRows()
  ]);
  const planIds = new Set(plan.map((p) => p.id));
  const notFound = rows.filter((r) => r.fileId && !planIds.has(r.fileId) && !newTree.ids.has(r.fileId));
  const alreadyMoved = rows.filter((r) => newTree.ids.has(r.fileId)).length;
  const kodes = new Set(Array.from(newTree.kodes).concat(plan.map((p) => p.kode)));
  const state = loadState();

  log("\nFolder lama: " + (oldRoot ? "FORM LISTING (" + oldRoot.id + ")" : "tidak ada"));
  log("Submission yang akan dipindah: " + plan.length);
  log("Data Review Form: " + rows.length + " baris, " + alreadyMoved + " sudah di root privat, "
    + rows.filter((r) => planIds.has(r.fileId)).length + " ada di folder lama.");
  if (state.stripPending.length) {
    log("Sudah dipindah tapi link publiknya belum dicabut (dicoba lagi): " + state.stripPending.length);
  }
  if (notFound.length) {
    log("Baris Review Form yang foldernya tidak ditemukan di folder lama maupun root privat: " + notFound.length);
    notFound.slice(0, 20).forEach((r) => log("  " + r.fileId + "  " + r.kodeAgen + "  " + (r.judul || r.tanggal)));
    if (notFound.length > 20) log("  ...");
  }
  if (loose.length) {
    log("Item di luar pola folder (tidak dipindah, cek manual): " + loose.length);
    loose.slice(0, 20).forEach((name) => log("  " + name));
  }
  const unknown = Array.from(new Set(plan.map((p) => p.kode))).filter((k) => !agentMap[k]);
  if (unknown.length) log("Kode folder yang tidak ada di Data Agen: " + unknown.join(", "));
  printSharePlan(agentMap, kodes);
  log("Waktu membaca: " + minutes(Date.now() - started));

  if (!apply) {
    log("\nDry run, belum ada yang diubah. Jalankan dengan --apply untuk memindah.");
    return;
  }

  const failures = [];
  let linksRemoved = 0;

  // Moves that already happened in an earlier run but whose link removal
  // failed.
  const retryIds = state.stripPending.slice();
  await runPool(retryIds, async (id) => {
    try {
      const removed = await stripPublicAccess({ id }, 0);
      linksRemoved += removed;
      state.stripPending = state.stripPending.filter((x) => x !== id);
      saveState(state);
    } catch (err) {
      failures.push("Cabut link " + id + ": " + message(err));
    }
  });

  const monthFolder = targetFolders();
  const moveStarted = Date.now();
  let moved = 0;
  let finished = 0;
  log("\nMemindah " + plan.length + " submission...");
  await runPool(plan, async (item) => {
    const label = item.kode + "/" + item.monthName + "/" + item.name;
    try {
      const target = await monthFolder(item.kode, item.monthName);
      await drive.moveFile(item.id, item.fromId, target.id);
    } catch (err) {
      failures.push(label + ": " + message(err));
      return;
    }
    moved++;
    try {
      const removed = await stripPublicAccess({ id: item.id }, 0);
      linksRemoved += removed;
    } catch (err) {
      state.stripPending.push(item.id);
      saveState(state);
      failures.push(label + " (sudah dipindah, link publik belum dicabut): " + message(err));
    }
    const done = ++finished;
    if (done % 10 === 0 || done === plan.length) {
      const elapsed = Date.now() - moveStarted;
      log("Dipindah " + done + "/" + plan.length + " (" + minutes(elapsed) + ", perkiraan sisa "
        + minutes(elapsed / done * (plan.length - done)) + ")");
    }
  });
  log("\nSelesai memindah " + moved + " submission, " + linksRemoved + " link publik dicabut.");

  // Empty old folders go to the trash (restorable for about 30 days): agent
  // folders first, then month folders, then FORM LISTING itself.
  let trashed = 0;
  const counts = [];
  await runPool(Array.from(new Set(plan.map((p) => p.fromId))), async (id) => { counts.push(await trashIfEmpty(id, failures)); });
  await runPool(Array.from(new Set(plan.map((p) => p.monthId))), async (id) => { counts.push(await trashIfEmpty(id, failures)); });
  if (oldRoot) counts.push(await trashIfEmpty(oldRoot.id, failures));
  trashed = counts.reduce((a, b) => a + b, 0);
  log("Folder lama kosong dipindah ke trash: " + trashed);

  printSyncSummary(await formListingDrive.syncAll());

  if (failures.length) {
    log("\nGagal (" + failures.length + "), jalankan ulang script untuk mencoba lagi:");
    failures.forEach((line) => log("  " + line));
    process.exitCode = 1;
  }
  log("Selesai dalam " + minutes(Date.now() - started) + ".");
}

if (require.main === module) {
  main().catch((err) => {
    log("Error: " + message(err));
    process.exitCode = 1;
  }).finally(async () => {
    // An open MySQL pool or idle Google connections would keep Node (and the
    // "Run JS Script" status) running after the work is done.
    await db.closePool().catch(() => {});
    setTimeout(() => process.exit(process.exitCode || 0), 2000).unref();
  });
}

module.exports = { main };
