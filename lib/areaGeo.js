"use strict";

// Peta Listing: a point on the map for every area text ("Banyumanik",
// "Jl. Setiabudi Semarang"). One text is one point, and it does not have to
// be exact: the map only shows roughly where listings are.
//
// Points come from OpenStreetMap's Nominatim and stay in hepi_area_geo, so
// each text is looked up once. The 10-minute cron does a few at a time and
// "npm run geocode:areas" does all of them. source says where a point is from:
//   auto      found by Nominatim
//   manual    placed by HPSAM / HPELS on the map; never looked up again
//   notfound  looked up without a result; listed under "Tanpa lokasi"
//
// Nominatim's usage policy: at most one request a second, a User-Agent that
// names the app, and results kept instead of asked for again.
// https://operations.osmfoundation.org/policies/nominatim/

const access = require("./access");
const agents = require("./agents");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");
const supportDb = require("./supportDb");
const { ATTENDANCE_OFFICE_LAT, ATTENDANCE_OFFICE_LON, FEATURES, SUPER_CODES } = require("./config");

const TABLE = extraDb.TABLES.areaGeo.table;
const SEARCH_URL = "https://nominatim.openstreetmap.org/search";
const MIN_GAP_MS = 1100;
const REQUEST_TIMEOUT_MS = 10000;
const MAX_KEY = 191;
const CRON_MAX_AREAS = 20;
const CRON_MAX_MS = 30000;
// OpenStreetMap grows, so a text without a result is tried again later.
const RETRY_AFTER_MS = 30 * 24 * 3600 * 1000;
const MAX_TRIES = 3;
// After "too many requests" or "blocked" the cron leaves Nominatim alone.
const PAUSE_MS = 6 * 3600 * 1000;
// Greater Semarang: about 45 km around the office (Kendal, Demak, Ungaran,
// Salatiga).
const BOX_DEGREES = 0.42;
// A manual point outside Indonesia is a slip of the finger.
const INDONESIA = { latMin: -11.5, latMax: 6.5, lonMin: 94.5, lonMax: 141.5 };
const NEAR_STATES = /jawa tengah|central java|yogyakarta/i;

let lastRequestAt = 0;
let pausedUntil = 0;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function pool() {
  return extraDb.getPool();
}

// The same text typed with other capitals or spaces is the same area.
// html/peta.html has the same function (areaKey).
function keyOf(area) {
  return String(area == null ? "" : area).toLowerCase().replace(/\s+/g, " ").trim().slice(0, MAX_KEY);
}

function canEdit(agentCode) {
  return SUPER_CODES.indexOf(String(agentCode || "").toUpperCase().trim()) >= 0;
}

async function requireUser(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (!access.featuresFor(agent).peta) throw httpError(403, "Menu ini tidak tersedia untuk akun kamu.");
  return agent;
}

// ---------- the page ----------

// Every distinct area text of the listings, the ones with the most listings
// that are still available first.
async function listingAreas() {
  const byKey = new Map();
  (await listings.getListings()).forEach((item) => {
    const key = keyOf(item.area);
    if (!key) return;
    const entry = byKey.get(key) || { key, text: String(item.area).replace(/\s+/g, " ").trim(), active: 0, total: 0 };
    entry.total++;
    if (String(item.sold || "").toLowerCase() !== "ya") entry.active++;
    byKey.set(key, entry);
  });
  return Array.from(byKey.values()).sort((a, b) => b.active - a.active || b.total - a.total);
}

// areas: [[key, lat, lon], ...]. waiting: areas that were never looked up.
async function areas(agentCode) {
  const agent = await requireUser(agentCode);
  const [used, [rows]] = await Promise.all([
    listingAreas(),
    pool().query("SELECT area_key, lat, lon FROM " + TABLE)
  ]);
  const known = new Map(rows.map((r) => [r.area_key, r]));
  const out = [];
  let waiting = 0;
  used.forEach((area) => {
    const row = known.get(area.key);
    if (!row) waiting++;
    else if (row.lat != null && row.lon != null) out.push([area.key, Number(row.lat), Number(row.lon)]);
  });
  return { areas: out, waiting, canEdit: canEdit(agent.kode) };
}

// "Pindahkan titik": the point for one area text, placed by hand.
async function savePoint(agentCode, body) {
  const agent = await requireUser(agentCode);
  if (!canEdit(agent.kode)) throw httpError(403, "Hanya pengelola yang bisa memindahkan titik.");
  const key = keyOf(body && body.area);
  const lat = Number(body && body.lat);
  const lon = Number(body && body.lon);
  if (!key) throw httpError(400, "Area tidak valid.");
  if (!(lat >= INDONESIA.latMin && lat <= INDONESIA.latMax && lon >= INDONESIA.lonMin && lon <= INDONESIA.lonMax)) {
    throw httpError(400, "Titik itu di luar Indonesia. Coba ketuk lagi.");
  }
  const area = (await listingAreas()).find((a) => a.key === key);
  if (!area) throw httpError(404, "Tidak ada listing dengan area itu lagi.");
  await pool().execute(
    "INSERT INTO " + TABLE + " (area_key, area_text, lat, lon, source, tries, updated_at) VALUES (?, ?, ?, ?, 'manual', 0, ?)"
    + " ON DUPLICATE KEY UPDATE lat = VALUES(lat), lon = VALUES(lon), source = 'manual', updated_at = VALUES(updated_at)",
    [key, area.text.slice(0, 255), lat, lon, db.nowDb()]
  );
  return { ok: true, area: [key, lat, lon] };
}

// ---------- Nominatim ----------

// Names the app and its address, never a person or an email address.
function userAgent() {
  const own = String(process.env.GEOCODER_USER_AGENT || "").trim();
  if (own) return own;
  const site = String(process.env.PUBLIC_ORIGIN || "").trim();
  return "hepi-listings/1.0" + (/^https:\/\//i.test(site) ? " (+" + site.replace(/\/+$/, "") + ")" : "");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The best result for a text, or null. bounded: only inside greater
// Semarang; otherwise that box only comes first. Throws when Nominatim
// cannot be used right now, so "no answer" is never saved as "not found".
async function search(text, bounded) {
  const wait = lastRequestAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
  const lat = ATTENDANCE_OFFICE_LAT;
  const lon = ATTENDANCE_OFFICE_LON;
  const params = new URLSearchParams({
    q: text,
    format: "jsonv2",
    limit: "1",
    addressdetails: "1",
    countrycodes: "id",
    "accept-language": "id",
    viewbox: [lon - BOX_DEGREES, lat + BOX_DEGREES, lon + BOX_DEGREES, lat - BOX_DEGREES].map((n) => n.toFixed(4)).join(","),
    bounded: bounded ? "1" : "0"
  });
  const response = await fetch(SEARCH_URL + "?" + params.toString(), {
    headers: { "User-Agent": userAgent(), Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) {
    const err = new Error("Nominatim answered " + response.status);
    err.status = response.status;
    throw err;
  }
  const found = (await response.json())[0];
  const point = found ? { lat: Number(found.lat), lon: Number(found.lon) } : null;
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return null;
  point.category = String(found.category || "");
  point.state = String((found.address && (found.address.state || found.address.region)) || "");
  return point;
}

// Words that only say what kind of place it is ("Perum Graha Padma"), and
// house or block numbers, which OpenStreetMap does not know.
function cleaned(text) {
  return String(text)
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(?:blok|kavling|kav|nomor|no|rt|rw|km)\b\.?\s*(?:[a-z]{0,2}\s*[-./]?\s*\d+[a-z]?|[a-z]\b)?(?:\s*[-./]\s*\d+[a-z]?)*/gi, " ")
    .replace(/\b(?:jalan|jln|jl|gang|gg|perumahan|perumnas|perum|komplek|kompleks|cluster|kawasan|daerah|area|kelurahan|kel|kecamatan|kec|kabupaten|kab|desa|ds)\b\.?/gi, " ")
    .replace(/\b\d+[a-z]?\b/gi, " ")
    .replace(/[^\p{L}\p{N}\s,.'-]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+,/g, ",")
    .replace(/^[\s,.-]+|[\s,.-]+$/g, "");
}

// The district agents often end with ("Griya Asri Tembalang", "Jl.
// Majapahit Semarang Timur"). Words that many names share say too little.
const DIRECTION = /^(timur|barat|utara|selatan|tengah)$/i;
const VAGUE = /^(semarang|kota|raya|indah|asri|permai|baru|lama|atas|bawah|city|residence|regency|estate|hills?|village|park|garden)$/i;
function lastPlace(clean) {
  const words = clean.split(/[\s,]+/);
  const last = words[words.length - 1];
  if (DIRECTION.test(last)) return words.length > 2 ? words.slice(-2).join(" ") : "";
  return words.length > 1 && !VAGUE.test(last) ? last : "";
}

// What to ask, in order. A text outside greater Semarang ("Jepara", "Jl.
// Slamet Riyadi, Solo") is only looked for further away after the whole
// text gave nothing nearby. After that, parts of the text; the last word
// alone only counts when it is the name of a place.
function queriesFor(text) {
  const whole = String(text).replace(/\s+/g, " ").trim();
  const clean = cleaned(whole);
  const parts = clean.split(",").map((s) => s.trim());
  const near = clean.split(/\b(?:dekat|deket|dkt|belakang|depan|samping|sebelah|seberang)\b/i).map(cleaned);
  const list = [
    { q: whole, bounded: true },
    { q: clean, bounded: true },
    { q: clean || whole, bounded: false },
    { q: parts.length > 1 ? parts[parts.length - 1] : "", bounded: true },
    { q: parts.length > 1 ? parts[0] : "", bounded: true },
    { q: near.length > 1 ? near[0] : "", bounded: true },
    { q: near.length > 1 ? near[near.length - 1] : "", bounded: true },
    { q: lastPlace(clean), bounded: true, placeOnly: true }
  ];
  const seen = new Set();
  return list.filter((item) => {
    const id = item.q.toLowerCase() + "|" + item.bounded;
    if (item.q.length < 3 || seen.has(id)) return false;
    seen.add(id);
    // A fallback to just "Semarang" would pile everything up downtown.
    return item.q === whole || item.q === clean || !/^(kota )?semarang$/i.test(item.q);
  });
}

function isPlace(point) {
  return point.category === "boundary" || point.category === "place";
}

async function locate(text) {
  for (const item of queriesFor(text)) {
    const point = await search(item.q, item.bounded);
    if (!point) continue;
    if (item.placeOnly && !isPlace(point)) continue;
    // Far away, a shop or street that happens to share the name is a wrong
    // guess; a town or district is a listing outside Semarang.
    if (!item.bounded && !NEAR_STATES.test(point.state) && !isPlace(point)) continue;
    return point;
  }
  return null;
}

// Looks up the areas that have no point yet. A point placed by hand in the
// meantime is kept. source is written last: MySQL uses the new value of a
// column in the assignments after it.
const SAVE_SQL = "INSERT INTO " + TABLE + " (area_key, area_text, lat, lon, source, tries, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)"
  + " ON DUPLICATE KEY UPDATE lat = IF(source = 'manual', lat, VALUES(lat)), lon = IF(source = 'manual', lon, VALUES(lon)),"
  + " tries = tries + 1, updated_at = IF(source = 'manual', updated_at, VALUES(updated_at)), source = IF(source = 'manual', source, VALUES(source))";

async function fill(options) {
  extraDb.requireEnabled();
  const opts = options || {};
  const deadline = Date.now() + (opts.maxMs || Infinity);
  const result = { ok: true, looked: 0, found: 0, notFound: 0, left: 0 };
  // One process at a time, so the cron and the script together stay under
  // one request a second.
  const run = await supportDb.withNamedLock("geocode-areas", async () => {
    const used = await listingAreas();
    const [rows] = await pool().query("SELECT area_key, source, tries, updated_at FROM " + TABLE);
    const known = new Map(rows.map((r) => [r.area_key, r]));
    const retryBefore = Date.now() - RETRY_AFTER_MS;
    const fresh = used.filter((a) => !known.has(a.key));
    const again = used.filter((a) => {
      const row = known.get(a.key);
      if (!row || row.source !== "notfound") return false;
      if (opts.retryAll) return true;
      return Number(row.tries) < MAX_TRIES && Date.parse(db.fromDbDateTime(row.updated_at)) < retryBefore;
    });
    const todo = fresh.concat(again);
    result.left = todo.length;
    for (const area of todo) {
      if (result.looked >= (opts.maxAreas || Infinity) || Date.now() > deadline) break;
      const point = await locate(area.text);
      await pool().execute(SAVE_SQL, [
        area.key, area.text.slice(0, 255), point ? point.lat : null, point ? point.lon : null, point ? "auto" : "notfound", db.nowDb()
      ]);
      result.looked++;
      result.left--;
      if (point) result.found++;
      else result.notFound++;
      if (opts.onArea) opts.onArea(area, point, result);
    }
  });
  if (!run.locked) return { ok: true, skipped: "another run is busy" };
  return result;
}

// Every 10 minutes: usually nothing to do.
async function handleCron() {
  if (!extraDb.enabled() || FEATURES.peta === "off") return { ok: true, skipped: true };
  if (Date.now() < pausedUntil) return { ok: true, skipped: "paused" };
  try {
    return await fill({ maxAreas: CRON_MAX_AREAS, maxMs: CRON_MAX_MS });
  } catch (err) {
    if (err && (err.status === 403 || err.status === 429)) pausedUntil = Date.now() + PAUSE_MS;
    throw err;
  }
}

module.exports = {
  keyOf,
  cleaned,
  queriesFor,
  locate,
  areas,
  savePoint,
  fill,
  handleCron
};
