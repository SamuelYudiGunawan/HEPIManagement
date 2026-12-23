"use strict";

// TERSEWA: a Sewa listing that is rented out, and when its lease ends.
//
// The listing is marked with the same stored flag as SOLD (listings.markAsSold),
// so everything that already treats a SOLD listing as gone (sorted last, left
// out of Kebutuhan Buyer) does the same for a rented one, and Sewa listings
// marked SOLD before this feature are simply TERSEWA without lease dates.
// hepi_rentals only adds who rented it out and, when the agent wants a
// reminder, the lease dates.
//
// Reminders go out 3, 2 and 1 months before the end and on the last day, each
// once, to whoever marked the listing and to the listing's agent at that
// moment (a listing can move to another agent during the lease).

const access = require("./access");
const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");
const push = require("./push");

const TABLE = extraDb.TABLES.rentals.table;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_MONTHS = 120;
// WIB. A whole day window (not one hour like the Leads reminder), so a lease
// saved in the afternoon of its last day is still reminded that day.
const REMIND_FROM_HOUR = 8;
const REMIND_UNTIL_HOUR = 20;

// In time order. The column names are fixed here, never taken from a request.
const STEPS = [
  { flag: "sent_3m", months: 3, title: "Sewa berakhir 3 bulan lagi" },
  { flag: "sent_2m", months: 2, title: "Sewa berakhir 2 bulan lagi" },
  { flag: "sent_1m", months: 1, title: "Sewa berakhir 1 bulan lagi" },
  { flag: "sent_end", months: 0, title: "Masa sewa habis" }
];

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function pool() {
  return extraDb.getPool();
}

function codeOf(agent) {
  return String((agent && agent.kode) || "").toUpperCase().trim();
}

function canUse(agent) {
  return access.featuresFor(agent).tersewa === true;
}

async function requireUser(agentCode) {
  extraDb.requireEnabled();
  const agent = await agents.requireAgent(agentCode);
  if (!canUse(agent)) throw httpError(403, "Fitur ini tidak tersedia untuk akun kamu.");
  return agent;
}

function isYes(value) {
  return String(value || "").toUpperCase().trim() === "YA";
}

function isSewa(kategori) {
  return String(kategori || "").toLowerCase().trim() === "sewa";
}

// "Rumah Banyumanik"
function listingName(listing) {
  return [listing && listing.tipe, listing && listing.area]
    .map((part) => String(part || "").trim())
    .filter((part) => part && part !== "-")
    .join(" ") || "Listing";
}

function detailUrl(fileId) {
  // #tersewa opens the lease form on the detail page right away.
  return "/?id=" + encodeURIComponent(fileId) + "#tersewa";
}

// The listing as stored now, not the cached list: who may mark it and
// whether it is rented out are decided on this.
async function findSewaListing(value) {
  const fileId = String(value || "").trim();
  if (!ID_RE.test(fileId)) throw httpError(400, "Listing tidak valid.");
  const found = await listings.findPropertyRow(fileId);
  if (!found) throw httpError(404, "Listing tidak ditemukan.");
  if (!isSewa(found.obj.kategori)) throw httpError(400, "TERSEWA hanya untuk listing Sewa.");
  return { fileId, agen: String(found.obj.agen || "").trim(), rented: isYes(found.obj.sold) };
}

function requireMarker(agent, listing, marking) {
  if (listings.canMarkSold(agent, listing.agen)) return;
  const err = listings.notListingAgentError(listing.agen, marking, true);
  err.statusCode = 403;
  throw err;
}

async function readRow(fileId) {
  const [rows] = await pool().query(
    "SELECT file_id, marked_by, rented_by, remind, start_date, months, end_date, sent_3m, sent_2m, sent_1m, sent_end FROM "
      + TABLE + " WHERE file_id = ?",
    [fileId]
  );
  return rows[0] || null;
}

function publicRental(row) {
  if (!row) return null;
  return {
    rentedBy: row.rented_by === "lainnya" ? "lainnya" : "saya",
    remind: Number(row.remind) === 1,
    startDate: row.start_date || "",
    months: row.months == null ? null : Number(row.months),
    endDate: row.end_date || ""
  };
}

// What the form asks. Dates only matter for the reminder, so without one
// none are kept.
function readLease(body) {
  const rentedBy = String(body.rentedBy || "");
  if (rentedBy !== "saya" && rentedBy !== "lainnya") throw httpError(400, "Pilih dulu disewakan oleh siapa.");
  if (typeof body.remind !== "boolean") throw httpError(400, "Pilih dulu: mau dapat pengingat sewa berakhir atau tidak.");
  if (!body.remind) return { rentedBy, remind: false, startDate: null, months: null, endDate: null };
  const startDate = String(body.startDate || "").trim();
  try {
    dates.parseDateInput(startDate);
  } catch (err) {
    throw httpError(400, "Isi tanggal mulai sewa.");
  }
  const months = Number(body.months);
  if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS) {
    throw httpError(400, "Isi lama sewa 1 sampai " + MAX_MONTHS + " bulan.");
  }
  const endDate = dates.addMonths(startDate, months);
  if (endDate < dates.ymd(new Date())) {
    throw httpError(400, "Dengan tanggal itu sewanya sudah berakhir " + dates.longDay(endDate) + ". Cek lagi mulai dan lama sewanya.");
  }
  return { rentedBy, remind: true, startDate, months, endDate };
}

// The day a step's reminder is due.
function stepDay(step, endDate) {
  return step.months ? dates.addMonths(endDate, -step.months) : endDate;
}

// A lease entered with two months left never gets the "3 bulan lagi" one:
// steps already reached count as sent. The last day itself always reminds.
function startFlags(lease, today) {
  return STEPS.map((step) => (lease.remind && step.months && stepDay(step, lease.endDate) <= today ? 1 : 0));
}

async function get(agentCode, body) {
  const agent = await requireUser(agentCode);
  const listing = await findSewaListing(body && body.fileId);
  requireMarker(agent, listing, !listing.rented);
  const row = listing.rented ? await readRow(listing.fileId) : null;
  return { rented: listing.rented, rental: publicRental(row) };
}

// Marks the listing TERSEWA, or saves changes (a new end date after an
// extension, for example) when it already is.
async function save(agentCode, body) {
  const agent = await requireUser(agentCode);
  const kode = codeOf(agent);
  const listing = await findSewaListing(body && body.fileId);
  requireMarker(agent, listing, true);
  const lease = readLease(body || {});
  await listings.markAsSold(listing.fileId, kode, "SOLD", { tersewa: true });

  // Lease data of an earlier rental (the listing was made active again some
  // other way) does not carry over to this one.
  const old = listing.rented ? await readRow(listing.fileId) : null;
  const sameLease = !!old && Number(old.remind) === 1 && lease.remind && old.end_date === lease.endDate;
  const sent = sameLease ? STEPS.map((step) => Number(old[step.flag])) : startFlags(lease, dates.ymd(new Date()));
  const now = db.nowDb();
  await pool().query(
    "INSERT INTO " + TABLE + " (file_id, marked_by, rented_by, remind, start_date, months, end_date,"
      + " sent_3m, sent_2m, sent_1m, sent_end, created_at, updated_at)"
      + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      + " ON DUPLICATE KEY UPDATE marked_by = VALUES(marked_by), rented_by = VALUES(rented_by), remind = VALUES(remind),"
      + " start_date = VALUES(start_date), months = VALUES(months), end_date = VALUES(end_date),"
      + " sent_3m = VALUES(sent_3m), sent_2m = VALUES(sent_2m), sent_1m = VALUES(sent_1m), sent_end = VALUES(sent_end),"
      + " updated_at = VALUES(updated_at)",
    // Someone else correcting the dates does not take over the reminders.
    [listing.fileId, old ? old.marked_by : kode, lease.rentedBy, lease.remind ? 1 : 0, lease.startDate, lease.months, lease.endDate]
      .concat(sent, [now, now])
  );
  return { ok: true, rental: publicRental(await readRow(listing.fileId)) };
}

// Cancel Sewa: the listing is active again and its lease is forgotten, which
// also stops the reminders.
async function cancel(agentCode, body) {
  const agent = await requireUser(agentCode);
  const listing = await findSewaListing(body && body.fileId);
  requireMarker(agent, listing, false);
  await listings.markAsSold(listing.fileId, codeOf(agent), "UNSOLD", { tersewa: true });
  await forgetListing(listing.fileId);
  return { ok: true };
}

// The listing is active again or was taken down.
async function forgetListing(fileId) {
  if (!extraDb.enabled() || !ID_RE.test(String(fileId || ""))) return;
  await pool().query("DELETE FROM " + TABLE + " WHERE file_id = ?", [fileId]);
}

// ---- reminders ----

// The listing behind a lease, or null when it is no longer rented out (then
// there is nothing to remind about). Listings of an inactive agent are not in
// the cached list, so those are read from the table.
async function rentedListing(fileId) {
  let item = await listings.cachedListing(fileId);
  if (!item) {
    const found = await listings.findPropertyRow(fileId);
    if (!found) return null;
    item = Object.assign({ kodeAgen: "" }, found.obj);
  }
  return isYes(item.sold) && isSewa(item.kategori) ? item : null;
}

function recipientsOf(row, listing) {
  return Array.from(new Set([row.marked_by, listing.kodeAgen].map((kode) => String(kode || "").toUpperCase().trim()).filter(Boolean)));
}

// Leases that end within 3 months (or already ended) for Pengingat: the ones
// this agent marked, and the ones on their own listings.
async function endingFor(agent, today) {
  if (!extraDb.enabled() || !canUse(agent)) return [];
  const kode = codeOf(agent);
  const [rows] = await pool().query(
    "SELECT file_id, marked_by, end_date FROM " + TABLE + " WHERE remind = 1 AND end_date <= ? ORDER BY end_date, file_id",
    [dates.addDays(today, 95)]
  );
  const out = [];
  for (const row of rows) {
    if (stepDay(STEPS[0], row.end_date) > today) continue;
    const listing = await rentedListing(row.file_id);
    if (!listing || recipientsOf(row, listing).indexOf(kode) < 0) continue;
    out.push({ fileId: row.file_id, name: listingName(listing), endDate: row.end_date, url: detailUrl(row.file_id) });
  }
  return out;
}

// The latest step whose day has come. Earlier ones that were missed (the
// server was down) are skipped instead of arriving all at once.
function dueStepIndex(row, today) {
  for (let i = STEPS.length - 1; i >= 0; i--) {
    if (stepDay(STEPS[i], row.end_date) <= today) return i;
  }
  return -1;
}

async function handleReminderCron(now) {
  const current = now instanceof Date ? now : new Date();
  const hour = dates.partsInTz(current).hour;
  if (hour < REMIND_FROM_HOUR || hour >= REMIND_UNTIL_HOUR) return { ok: true, skipped: true, reason: "outside_reminder_time" };
  if (!extraDb.enabled()) return { ok: true, skipped: true, reason: "no_database" };
  const today = dates.ymd(current);
  const [rows] = await pool().query(
    "SELECT file_id, marked_by, end_date, sent_3m, sent_2m, sent_1m, sent_end FROM " + TABLE
      + " WHERE remind = 1 AND sent_end = 0 AND end_date <= ? ORDER BY end_date, file_id",
    [dates.addDays(today, 95)]
  );
  const due = rows.map((row) => ({ row, at: dueStepIndex(row, today) }))
    .filter((d) => d.at >= 0 && !Number(d.row[STEPS[d.at].flag]));
  if (!due.length) return { ok: true, skipped: true, reason: "nothing_due", date: today };

  const agentMap = await agents.getAgentDataFromSheet();
  let leases = 0, notified = 0;
  for (const { row, at } of due) {
    const listing = await rentedListing(row.file_id);
    if (!listing) continue;
    const step = STEPS[at];
    // Claimed in the row itself, so two cron calls at once send it once and
    // changed dates (which reset these) are reminded again.
    const [claimed] = await pool().query(
      "UPDATE " + TABLE + " SET " + STEPS.slice(0, at + 1).map((s) => s.flag + " = 1").join(", ")
        + " WHERE file_id = ? AND end_date = ? AND remind = 1 AND " + step.flag + " = 0",
      [row.file_id, row.end_date]
    );
    if (claimed.affectedRows !== 1) continue;
    leases++;
    const name = listingName(listing);
    for (const kode of recipientsOf(row, listing)) {
      const agent = agentMap[kode];
      if (!agent || !agents.isAgentActive(agent) || !canUse(agent)) continue;
      await push.notifyAgent(kode, {
        title: step.title,
        body: step.months
          ? name + " · berakhir " + dates.longDay(row.end_date)
          : name + ": perpanjang atau Cancel Sewa?",
        url: detailUrl(row.file_id)
      });
      notified++;
    }
  }
  return { ok: true, date: today, leases, notified };
}

module.exports = {
  canUse,
  get,
  save,
  cancel,
  forgetListing,
  endingFor,
  handleReminderCron
};
