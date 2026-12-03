"use strict";

// One-time move of existing Form Listing uploads to the private root.
//
//   Old: <listing root>/FORM LISTING/<Bulan Tahun>/<KODE>/<submission>
//   New: FORM_LISTING_ROOT_FOLDER_ID/<KODE>/<Bulan Tahun>/<submission>
//
// Drive keeps folder and file IDs when they move, so the Review Form data
// (MySQL or the sheet) keeps working without edits. For each submission the
// script first removes "anyone with the link" access from the folder and
// every file in it, then moves the folder. Afterwards empty old folders go
// to Drive's trash and every agent folder is shared with that agent's Data
// Agen emails. Without --apply it only reports what it would do. It is safe
// to run again: it continues with whatever is still in the old place.
//
//   node scripts/move-form-listing-private.js              (dry run)
//   node scripts/move-form-listing-private.js --apply
//   node scripts/move-form-listing-private.js --sync-only --apply

try { require("dotenv").config(); } catch (e) {}

const drive = require("../lib/drive");
const agents = require("../lib/agents");
const formListing = require("../lib/formListing");
const formListingDrive = require("../lib/formListingDrive");
const { ROOT_FOLDER_ID } = require("../lib/config");

const FOLDER_MIME = "application/vnd.google-apps.folder";
const CONCURRENCY = 4;
const MAX_DEPTH = 3;

function isFolder(item) {
  return item && item.mimeType === FOLDER_MIME;
}

function message(err) {
  return formListingDrive.errorMessage(err);
}

async function assertOutsideListingRoot(rootId) {
  if (!ROOT_FOLDER_ID) throw new Error("GOOGLE_DRIVE_ROOT_FOLDER_ID is not set.");
  if (rootId === ROOT_FOLDER_ID) {
    throw new Error("FORM_LISTING_ROOT_FOLDER_ID must be a different folder from GOOGLE_DRIVE_ROOT_FOLDER_ID.");
  }
  let current = rootId;
  for (let depth = 0; depth < 20 && current; depth++) {
    const meta = await drive.getFile(current, "id,name,parents,trashed");
    if (meta.trashed) throw new Error("FORM_LISTING_ROOT_FOLDER_ID points to a folder in the trash.");
    const parent = (meta.parents || [])[0];
    if (parent === ROOT_FOLDER_ID) {
      throw new Error("FORM_LISTING_ROOT_FOLDER_ID is inside the listing root, so it would inherit its sharing. Create it somewhere else.");
    }
    current = parent;
  }
}

async function walkOldTree(oldRootId) {
  const plan = [];
  const loose = [];
  const months = await drive.listChildren(oldRootId);
  for (const month of months) {
    if (!isFolder(month)) { loose.push("FORM LISTING/" + month.name); continue; }
    const agentFolders = await drive.listChildren(month.id);
    for (const agentFolder of agentFolders) {
      const where = "FORM LISTING/" + month.name + "/" + agentFolder.name;
      if (!isFolder(agentFolder)) { loose.push(where); continue; }
      const kode = String(agentFolder.name || "").toUpperCase().trim();
      const items = await drive.listChildren(agentFolder.id);
      for (const item of items) {
        if (!isFolder(item)) { loose.push(where + "/" + item.name); continue; }
        plan.push({ id: item.id, name: item.name, kode, monthName: month.name, fromId: agentFolder.id, monthId: month.id });
      }
    }
  }
  return { plan, loose };
}

// IDs of submission folders already in the private root.
async function walkNewTree(rootId) {
  const ids = new Set();
  const kodes = new Set();
  for (const agentFolder of await drive.listChildren(rootId)) {
    if (!isFolder(agentFolder)) continue;
    kodes.add(String(agentFolder.name || "").toUpperCase().trim());
    for (const month of await drive.listChildren(agentFolder.id)) {
      if (!isFolder(month)) continue;
      for (const item of await drive.listChildren(month.id)) ids.add(item.id);
    }
  }
  return { ids, kodes };
}

async function stripItem(fileId) {
  const perms = await drive.listPermissions(fileId);
  let removed = 0;
  for (const perm of perms) {
    if (perm.type === "anyone" || perm.type === "domain") {
      await drive.deletePermission(fileId, perm.id);
      removed++;
    }
  }
  return removed;
}

async function stripPublicAccess(folderId, depth) {
  let removed = await stripItem(folderId);
  if ((depth || 0) >= MAX_DEPTH) return removed;
  const children = await drive.listChildren(folderId);
  const results = await Promise.all(children.map((child) => (
    isFolder(child) ? stripPublicAccess(child.id, (depth || 0) + 1) : stripItem(child.id)
  )));
  results.forEach((n) => { removed += n; });
  return removed;
}

async function runPool(items, worker) {
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const index = next++;
      await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, lane));
}

function printSharePlan(agentMap, kodes) {
  const reviewers = formListingDrive.reviewerEmails(agentMap);
  console.log("\nAkses root (admin/adminkantor aktif): " + (reviewers.length ? reviewers.join(", ") : "(tidak ada)"));
  console.log("Akses per folder agen:");
  Array.from(kodes).sort().forEach((kode) => {
    const agent = agentMap[kode];
    if (!agent) {
      console.log("  " + kode + ": kode tidak ada di Data Agen, hanya admin/adminkantor yang bisa buka");
      return;
    }
    if (!agents.isAgentActive(agent)) {
      console.log("  " + kode + ": agen nonaktif, tidak dibagikan");
      return;
    }
    const emails = agent.emails || [];
    console.log("  " + kode + ": " + (emails.length ? emails.join(", ") : "(belum ada email, hanya lewat website)"));
  });
}

function printSyncSummary(summary) {
  console.log("\nSinkronisasi akses: " + summary.folders + " folder agen, "
    + summary.added.length + " akses ditambah, " + summary.removed.length + " akses dicabut.");
  summary.added.forEach((line) => console.log("  + " + line));
  summary.removed.forEach((line) => console.log("  - " + line));
  summary.warnings.forEach((line) => console.log("  ! " + line));
}

async function main(argv) {
  const args = argv || process.argv;
  const apply = args.includes("--apply");
  const syncOnly = args.includes("--sync-only");
  if (args.includes("--help")) {
    console.log("Usage: node scripts/move-form-listing-private.js [--apply] [--sync-only]");
    return;
  }
  const rootId = formListingDrive.rootId();
  await assertOutsideListingRoot(rootId);
  const self = await drive.getSelfEmail();
  console.log("Akun Google aplikasi: " + self);

  const rootMeta = await drive.getFile(rootId, "id,name");
  console.log("Root privat: " + rootMeta.name + " (" + rootId + ")");
  const agentMap = await agents.getAgentDataFromSheet(true);

  if (syncOnly) {
    if (!apply) {
      const { kodes } = await walkNewTree(rootId);
      printSharePlan(agentMap, kodes);
      console.log("\nDry run. Tambahkan --apply untuk menerapkan akses ini.");
      return;
    }
    printSyncSummary(await formListingDrive.syncAll());
    return;
  }

  const oldRoot = await drive.findChildFolder(ROOT_FOLDER_ID, formListing.FORM_LISTING_FOLDER_NAME);
  const { plan, loose } = oldRoot ? await walkOldTree(oldRoot.id) : { plan: [], loose: [] };
  const newTree = await walkNewTree(rootId);
  const rows = await formListing.listRows();
  const planIds = new Set(plan.map((p) => p.id));
  const notFound = rows.filter((r) => r.fileId && !planIds.has(r.fileId) && !newTree.ids.has(r.fileId));
  const alreadyMoved = rows.filter((r) => newTree.ids.has(r.fileId)).length;
  const kodes = new Set(Array.from(newTree.kodes).concat(plan.map((p) => p.kode)));

  console.log("\nFolder lama: " + (oldRoot ? "FORM LISTING (" + oldRoot.id + ")" : "tidak ada"));
  console.log("Submission yang akan dipindah: " + plan.length);
  console.log("Data Review Form: " + rows.length + " baris, " + alreadyMoved + " sudah di root privat, "
    + rows.filter((r) => planIds.has(r.fileId)).length + " ada di folder lama.");
  if (notFound.length) {
    console.log("Baris Review Form yang foldernya tidak ditemukan di folder lama maupun root privat: " + notFound.length);
    notFound.slice(0, 20).forEach((r) => console.log("  " + r.fileId + "  " + r.kodeAgen + "  " + (r.judul || r.tanggal)));
    if (notFound.length > 20) console.log("  ...");
  }
  if (loose.length) {
    console.log("Item di luar pola folder (tidak dipindah, cek manual): " + loose.length);
    loose.slice(0, 20).forEach((name) => console.log("  " + name));
  }
  const unknown = Array.from(new Set(plan.map((p) => p.kode))).filter((k) => !agentMap[k]);
  if (unknown.length) console.log("Kode folder yang tidak ada di Data Agen: " + unknown.join(", "));
  printSharePlan(agentMap, kodes);

  if (!apply) {
    console.log("\nDry run, belum ada yang diubah. Jalankan dengan --apply untuk memindah.");
    return;
  }

  // Target month folders first, one at a time, so parallel moves never race
  // to create the same agent or month folder twice.
  const targets = new Map();
  for (const item of plan) {
    const key = item.kode + "|" + item.monthName;
    if (!targets.has(key)) {
      const folder = await formListingDrive.monthFolderFor(item.kode, item.monthName);
      targets.set(key, folder.id);
    }
  }

  let moved = 0;
  let linksRemoved = 0;
  const failures = [];
  await runPool(plan, async (item) => {
    try {
      linksRemoved += await stripPublicAccess(item.id, 0);
      await drive.moveFile(item.id, item.fromId, targets.get(item.kode + "|" + item.monthName));
      moved++;
      if (moved % 10 === 0 || moved === plan.length) console.log("Dipindah " + moved + "/" + plan.length);
    } catch (err) {
      failures.push(item.kode + "/" + item.monthName + "/" + item.name + ": " + message(err));
    }
  });
  console.log("\nSelesai memindah " + moved + " submission, " + linksRemoved + " link publik dicabut.");

  // Empty old folders go to the trash (restorable for about 30 days).
  let trashed = 0;
  const agentFolderIds = new Set(plan.map((p) => p.fromId));
  const monthIds = new Set(plan.map((p) => p.monthId));
  for (const id of Array.from(agentFolderIds).concat(Array.from(monthIds), oldRoot ? [oldRoot.id] : [])) {
    try {
      if (!(await drive.listChildren(id)).length) {
        await drive.trashFile(id);
        trashed++;
      }
    } catch (err) {
      failures.push("Hapus folder lama " + id + ": " + message(err));
    }
  }
  console.log("Folder lama kosong dipindah ke trash: " + trashed);

  printSyncSummary(await formListingDrive.syncAll());

  if (failures.length) {
    console.log("\nGagal (" + failures.length + "), jalankan ulang script untuk mencoba lagi:");
    failures.forEach((line) => console.log("  " + line));
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Error: " + message(err));
    process.exitCode = 1;
  });
}

module.exports = { main };
