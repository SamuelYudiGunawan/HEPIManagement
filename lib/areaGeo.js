"use strict";

// Peta Listing: a point on the map for every area text ("Banyumanik",
// "Jl. Setiabudi Semarang"). One text is one point, and it does not have to
// be exact: the map only shows roughly where listings are.
//
// Points come from OpenStreetMap's Nominatim and stay in hepi_area_geo, so
// each text is looked up once. The 10-minute cron keeps a slow search going
// in the background; "npm run geocode:areas" shows how far it is. source says
// where a point is from:
//   auto      found by Nominatim, or taken from an area with the same name
//   manual    placed by HPSAM / HPELS on the map; never looked up again
//   notfound  looked up without a result; listed under "Tanpa lokasi"
//
// Nominatim is a free service on donated servers. What its usage policy asks
// for, and where it is done here:
// https://operations.osmfoundation.org/policies/nominatim/
//   - work that repeats or takes over a day: at most 4 questions a minute,
//     from one place at a time (GAP_MS, the lock in fill)
//   - never the same question twice (placesFrom, answers)
//   - stop when it says no (PAUSE_MS)
//   - a User-Agent that names the app, and no personal data
//   - another server, or none, without a new version (GEOCODER_URL)

const access = require("./access");
const agents = require("./agents");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");
const supportDb = require("./supportDb");
const { ATTENDANCE_OFFICE_LAT, ATTENDANCE_OFFICE_LON, FEATURES, SUPER_CODES } = require("./config");

const TABLE = extraDb.TABLES.areaGeo.table;
const JOB = "geocode-areas";
const SEARCH_URL = "https://nominatim.openstreetmap.org/search";
const GAP_MS = 20000;
const REQUEST_TIMEOUT_MS = 10000;
const MAX_KEY = 191;
// One background run ends before the next call of the 10-minute cron.
const CRON_MAX_MS = 9.5 * 60 * 1000;
// OpenStreetMap grows, so a text without a result is tried again later.
const RETRY_AFTER_MS = 30 * 24 * 3600 * 1000;
const MAX_TRIES = 3;
// After "too many requests" or "blocked" nobody asks anything for a day.
// Trying again sooner only makes a block last longer.
const PAUSE_MS = 24 * 3600 * 1000;
// This many failures in a row are an outage: the next run tries again.
const MAX_FAILURES = 3;
// Greater Semarang: about 45 km around the office (Kendal, Demak, Ungaran,
// Salatiga).
const BOX_DEGREES = 0.42;
// A manual point outside Indonesia is a slip of the finger.
const INDONESIA = { latMin: -11.5, latMax: 6.5, lonMin: 94.5, lonMax: 141.5 };
const NEAR_STATES = /jawa tengah|central java|yogyakarta/i;

let lastRequestAt = 0;
let running = null;
// Answers of this process, also the empty ones: many areas share a name.
const answers = new Map();
const TIME_UP = new Error("The time of this run is up.");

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

// Another server with the same API, or "off": the map then keeps the points it
// has.
function searchUrl() {
  const own = String(process.env.GEOCODER_URL || "").trim();
  if (/^(off|none|0|false)$/i.test(own)) return "";
  return own || SEARCH_URL;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The best result for a text, or null. bounded: only inside greater
// Semarang; otherwise that box only comes first. Throws when Nominatim
// cannot be used right now, so "no answer" is never saved as "not found".
async function search(text, bounded, run) {
  const wait = Math.max(0, lastRequestAt + GAP_MS - Date.now());
  if (Date.now() + wait > run.deadline) throw TIME_UP;
  if (wait) await sleep(wait);
  await run.keepLock();
  lastRequestAt = Date.now();
  const lat = ATTENDANCE_OFFICE_LAT;
  const lon = ATTENDANCE_OFFICE_LON;
  const url = new URL(searchUrl());
  Object.entries({
    q: text,
    format: "jsonv2",
    limit: "1",
    addressdetails: "1",
    countrycodes: "id",
    "accept-language": "id",
    viewbox: [lon - BOX_DEGREES, lat + BOX_DEGREES, lon + BOX_DEGREES, lat - BOX_DEGREES].map((n) => n.toFixed(4)).join(","),
    bounded: bounded ? "1" : "0"
  }).forEach(([name, value]) => url.searchParams.set(name, value));
  const response = await fetch(url, {
    headers: { "User-Agent": userAgent(), Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) {
    const err = new Error("Nominatim answered " + response.status);
    err.status = response.status;
    // Anything but an outage or a question it cannot read means: stop.
    err.refused = response.status !== 400 && !(response.status >= 500 && response.status <= 504);
    err.reply = (await response.text().catch(() => "")).replace(/<(style|script|title)[\s\S]*?<\/\1>|<[^>]*>/gi, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    throw err;
  }
  const found = (await response.json())[0];
  const point = found ? { lat: Number(found.lat), lon: Number(found.lon) } : null;
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return null;
  point.category = String(found.category || "");
  point.state = String((found.address && (found.address.state || found.address.region)) || "");
  return point;
}

async function ask(item, run) {
  const id = item.q.toLowerCase().replace(/[\s,.'-]+/g, " ") + "|" + item.bounded;
  if (!answers.has(id)) answers.set(id, await search(item.q, item.bounded, run));
  return answers.get(id);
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
const KIND = /^(rumah|tanah|ruko|rukan|gudang|kost?|kios|kantor|pabrik|apartemen|apartment|villa|hotel)$/i;
function lastPlace(clean) {
  const words = clean.split(/[\s,]+/);
  const last = words[words.length - 1];
  if (DIRECTION.test(last)) return words.length > 2 ? words.slice(-2).join(" ") : "";
  return words.length > 1 && !VAGUE.test(last) ? last : "";
}

// The name in a text: "Perum Plamongan Indah Blok C, Semarang" and "plamongan
// indah" are the same place. Empty when nothing but "Semarang" is left.
function placeKey(text) {
  const words = cleaned(text).toLowerCase().replace(/[.,'-]+/g, " ").split(" ").filter(Boolean);
  while (words.length && /^(semarang|kota)$/.test(words[words.length - 1])) words.pop();
  return words.join(" ");
}

// Every name with a point, so it does not have to be asked for again. A point
// placed by hand goes first.
function placesFrom(rows) {
  const places = new Map();
  rows.forEach((row) => {
    if (row.lat != null && row.lon != null) addPlace(places, row.area_text, { lat: Number(row.lat), lon: Number(row.lon) }, row.source === "manual");
  });
  return places;
}

function addPlace(places, text, point, first) {
  const key = placeKey(text);
  if (key.length < 3 || VAGUE.test(key) || DIRECTION.test(key) || KIND.test(key)) return;
  if (first || !places.has(key)) places.set(key, { lat: point.lat, lon: point.lon });
}

// The known place a longer text ends with: a building nobody has mapped in
// "Pinnacle Pandanaran Semarang" goes to Pandanaran.
function placeAtEnd(text, places) {
  const words = placeKey(text).split(" ");
  for (let from = 1; from < words.length; from++) {
    const point = places.get(words.slice(from).join(" "));
    if (point) return point;
  }
  return null;
}

// What to ask, in order: the text itself, then something wider. A text with
// "Semarang" may be about a town next to the city ("Mranggen Semarang"), so
// that is asked without it; any other text may be about a place further away
// ("Jepara", "Jl. Slamet Riyadi, Solo"). After that, parts of the text. One
// word alone only counts when it is the name of a place.
function queriesFor(text) {
  const whole = String(text).replace(/\s+/g, " ").trim();
  const clean = cleaned(whole);
  if (!clean) return [];
  const bare = clean.replace(/[\s,]*\b(?:kota\s+)?semarang$/i, "");
  const parts = clean.split(",").map((s) => s.trim());
  const near = clean.split(/\b(?:dekat|deket|dkt|belakang|depan|samping|sebelah|seberang)\b/i).map(cleaned);
  const list = [
    // Block and house numbers stay here: OpenStreetMap does not know them.
    { q: /[\d(]/.test(whole) ? "" : whole, bounded: true },
    { q: clean, bounded: true },
    /\bsemarang\b/i.test(whole)
      ? { q: bare, bounded: true, wider: true, placeOnly: !/\s/.test(bare) }
      : { q: clean, bounded: false, wider: true },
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
    // A fallback to just "Semarang" would pile everything up downtown, and
    // one to just "Ruko" ends at any ruko.
    return item.q === whole || item.q === clean || !(/^(kota )?semarang$/i.test(item.q) || KIND.test(item.q));
  });
}

function isPlace(point) {
  return point.category === "boundary" || point.category === "place";
}

async function locate(text, run) {
  for (const item of queriesFor(text)) {
    // No wider question for a text that ends with a place we have.
    const known = run.places.get(placeKey(item.q)) || (item.wider ? placeAtEnd(text, run.places) : null);
    if (known) return known;
    const point = await ask(item, run);
    if (!point) continue;
    if (item.placeOnly && !isPlace(point)) continue;
    // Far away, a shop or street that happens to share the name is a wrong
    // guess; a town or district is a listing outside Semarang.
    if (!item.bounded && !NEAR_STATES.test(point.state) && !isPlace(point)) continue;
    return point;
  }
  return placeAtEnd(text, run.places);
}

// Looks up the areas that have no point yet. A point placed by hand in the
// meantime is kept. source is written last: MySQL uses the new value of a
// column in the assignments after it.
const SAVE_SQL = "INSERT INTO " + TABLE + " (area_key, area_text, lat, lon, source, tries, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)"
  + " ON DUPLICATE KEY UPDATE lat = IF(source = 'manual', lat, VALUES(lat)), lon = IF(source = 'manual', lon, VALUES(lon)),"
  + " tries = tries + 1, updated_at = IF(source = 'manual', updated_at, VALUES(updated_at)), source = IF(source = 'manual', source, VALUES(source))";

async function savePointFor(area, point) {
  await pool().execute(SAVE_SQL, [
    area.key, area.text.slice(0, 255), point ? point.lat : null, point ? point.lon : null, point ? "auto" : "notfound", db.nowDb()
  ]);
}

// options:
//   maxMs     stop after this long
//   retryAll  also the ones without a result that are not due yet
//   onStart   called with what is known before the first question
//   onArea    called after every area that was looked up
async function fill(options) {
  extraDb.requireEnabled();
  const opts = options || {};
  const deadline = Date.now() + (opts.maxMs || Infinity);
  // One process at a time, so the cron and the script together stay under
  // the limit.
  const locked = await supportDb.withNamedLock(JOB, async (keepLock) => {
    const used = await listingAreas();
    const [rows] = await pool().query("SELECT area_key, area_text, lat, lon, source, tries, updated_at FROM " + TABLE);
    const known = new Map(rows.map((r) => [r.area_key, r]));
    const places = placesFrom(rows);
    const result = { ok: true, copied: 0, looked: 0, found: 0, notFound: 0, left: 0 };
    const retryBefore = Date.now() - RETRY_AFTER_MS;
    const fresh = [];
    const again = [];
    for (const area of used) {
      const row = known.get(area.key);
      if (row && row.source !== "notfound") continue;
      const point = places.get(placeKey(area.text)) || (row ? placeAtEnd(area.text, places) : null);
      if (point) {
        await savePointFor(area, point);
        result.copied++;
      } else if (!row) {
        fresh.push(area);
      } else if (opts.retryAll || (Number(row.tries) < MAX_TRIES && Date.parse(db.fromDbDateTime(row.updated_at)) < retryBefore)) {
        again.push(area);
      }
    }
    const todo = fresh.concat(again);
    result.left = todo.length;
    const pause = await supportDb.jobPause(JOB);
    if (pause) Object.assign(result, { pausedUntil: pause.until.toISOString(), reason: pause.note });
    if (!searchUrl()) result.off = true;
    if (opts.onStart) opts.onStart(Object.assign({}, result));
    if (pause || result.off) return result;

    const run = { places, deadline, keepLock };
    let failures = 0;
    for (const area of todo) {
      let point;
      try {
        point = await locate(area.text, run);
      } catch (err) {
        if (err === TIME_UP) break;
        if (err.refused) await supportDb.pauseJob(JOB, new Date(Date.now() + PAUSE_MS), String(err.status));
        failures++;
        if (err.refused || failures >= MAX_FAILURES) throw err;
        // Perhaps only this question: the others go on without it.
        continue;
      }
      failures = 0;
      await savePointFor(area, point);
      if (point) addPlace(places, area.text, point);
      result.looked++;
      result.left--;
      if (point) result.found++;
      else result.notFound++;
      if (opts.onArea) opts.onArea(area, point, result);
    }
    if (!result.left) answers.clear();
    return result;
  });
  return locked.locked ? locked.value : { ok: true, busy: true };
}

// How much of the map is filled, for the script.
async function progress() {
  const [used, [rows], pause] = await Promise.all([
    listingAreas(),
    pool().query("SELECT area_key, source FROM " + TABLE),
    supportDb.jobPause(JOB)
  ]);
  const sources = new Map(rows.map((r) => [r.area_key, r.source]));
  const result = { areas: used.length, withPoint: 0, notFound: 0, waiting: 0, listings: 0, listingsWithPoint: 0, pause };
  used.forEach((area) => {
    const source = sources.get(area.key);
    result.listings += area.total;
    if (!source) result.waiting++;
    else if (source === "notfound") result.notFound++;
    else {
      result.withPoint++;
      result.listingsWithPoint += area.total;
    }
  });
  return result;
}

// Every 10 minutes. Most of a run is waiting between two questions, so it goes
// on in the background; the cron only waits for what needs no question.
function handleCron(log) {
  if (!extraDb.enabled() || FEATURES.peta === "off") return Promise.resolve({ ok: true, skipped: true });
  if (running) return Promise.resolve({ ok: true, running: true });
  return new Promise((resolve, reject) => {
    let started = false;
    running = fill({
      maxMs: CRON_MAX_MS,
      onStart: (state) => {
        started = true;
        resolve(state);
      }
    }).then(resolve, (err) => {
      if (started && log) log.warn({ err: err.message, reply: err.reply }, err.refused ? "Area lookups were refused; the next try is in a day" : "Area lookups stopped until the next cron call");
      reject(err);
    }).finally(() => { running = null; });
  });
}

module.exports = {
  keyOf,
  cleaned,
  queriesFor,
  placeKey,
  placesFrom,
  placeAtEnd,
  locate,
  areas,
  savePoint,
  fill,
  progress,
  handleCron
};
