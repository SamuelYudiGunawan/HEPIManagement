"use strict";

// Remembers the Drive folders a Form Listing upload goes into, for example
// <private root>/HPAG1/Desember 2026, so a new submission does not search
// Drive for the same folders every time. Kept in memory and in
// data/drive-folder-cache.json so it survives app restarts. The caller checks
// the remembered folders in parallel with its own first Drive request; a
// folder that was trashed, renamed or moved is forgotten and looked up again.

const fs = require("fs");
const path = require("path");
const drive = require("./drive");
const { DATA_DIR } = require("./config");

const CACHE_FILE = path.join(DATA_DIR, "drive-folder-cache.json");
// A month folder is only written to during its own month.
const MAX_AGE_MS = 40 * 24 * 60 * 60 * 1000;

let entries = null;

function keyOf(rootId, names) {
  return [rootId].concat(names).join("/");
}

function load() {
  if (entries) return entries;
  entries = {};
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
      if (data && typeof data === "object" && !Array.isArray(data)) entries = data;
    }
  } catch (e) {
    entries = {};
  }
  return entries;
}

function fresh(entry, now) {
  return !!entry && Array.isArray(entry.ids) && now - Number(entry.at) < MAX_AGE_MS;
}

// The cache is only a speed-up: a failed write is ignored.
function save() {
  try {
    const now = Date.now();
    Object.keys(entries).forEach((key) => {
      if (!fresh(entries[key], now)) delete entries[key];
    });
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = CACHE_FILE + "." + process.pid + ".tmp";
    fs.writeFileSync(tmpFile, JSON.stringify(entries));
    fs.renameSync(tmpFile, CACHE_FILE);
  } catch (e) {
    // ignore
  }
}

function get(rootId, names) {
  const entry = load()[keyOf(rootId, names)];
  if (!fresh(entry, Date.now()) || entry.ids.length !== names.length) return null;
  return entry.ids.slice();
}

function remember(rootId, names, ids) {
  load()[keyOf(rootId, names)] = { ids: ids.slice(), at: Date.now() };
  save();
}

function forget(rootId, names) {
  const all = load();
  const key = keyOf(rootId, names);
  if (!all[key]) return;
  delete all[key];
  save();
}

// True when every remembered folder still exists outside the trash, still
// has its name and still sits in the expected parent. Any error counts as
// "not valid", which only means the slow lookup runs instead.
async function verify(rootId, names, ids) {
  try {
    const metas = await Promise.all(ids.map((id) => drive.getFile(id, "id,name,parents,trashed")));
    return metas.every((meta, i) => !meta.trashed
      && meta.name === names[i]
      && (meta.parents || []).includes(i === 0 ? rootId : ids[i - 1]));
  } catch (err) {
    return false;
  }
}

function resetForTests() {
  entries = null;
}

module.exports = { get, remember, forget, verify, CACHE_FILE, resetForTests };
