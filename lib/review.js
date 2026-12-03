"use strict";

const dates = require("./dates");
const agents = require("./agents");
const appDb = require("./appDb");
const reviewDb = require("./reviewDb");
const formListing = require("./formListing");
const listings = require("./listings");
const revision = require("./revision");

const REVIEW_TZ = "Asia/Jakarta";

async function listToday(agentCode) {
  const [allListings, revisions] = await Promise.all([
    // Must be current. With MySQL the cached list is checked against the
    // table (one small query); with Sheets it is read fresh, because edits
    // made directly in the sheet never reach the cache.
    listings.getListings(!listings.cacheIsChecked()),
    revision.listForToday()
  ]);
  const today = dates.ymd(new Date(), REVIEW_TZ);
  const items = [];
  const listingById = {};
  (allListings || []).forEach((row) => { listingById[row.fileId] = row; });
  (allListings || []).forEach((row) => {
    if (!row.dateCreated || dates.toDateKey(row.dateCreated, REVIEW_TZ) !== today) return;
    items.push({ kind: "listing", label: "Listing Baru", id: row.fileId, title: row.area || row.fileName || row.fileId, agent: row.agen || row.kodeAgen, status: row.sold === "YA" ? "SOLD" : "Tayang", dateCreated: row.dateCreated, url: "/?id=" + encodeURIComponent(row.fileId), listing: row });
  });
  (revisions.rows || []).forEach((row) => {
    if (row.status !== "selesai" || dates.toDateKey(row.dateUpdated, REVIEW_TZ) !== today) return;
    items.push({ kind: "revision", label: "Revisi", id: row.revisionId, title: row.namaListing || (listingById[row.fileId] && listingById[row.fileId].area) || row.fileId, agent: row.namaAgen || row.kodeAgen, status: row.status, dateCreated: row.dateUpdated || row.dateCreated, url: "/revisi-review", revision: publicRevision(row), listing: listingById[row.fileId] || null });
  });
  items.sort((a, b) => String(b.dateCreated).localeCompare(String(a.dateCreated)));
  return { date: today, items };
}

// Every agent sees today's finished revisions, so only what the page shows
// is sent: not the agent's note, the office feedback or the narrative.
function publicRevision(row) {
  return {
    revisionId: row.revisionId,
    fileId: row.fileId,
    namaListing: row.namaListing,
    namaAgen: row.namaAgen,
    status: row.status,
    dateUpdated: row.dateUpdated
  };
}

// Requests waiting for a reviewer, shown next to Review Form and Review
// Revisi in the menu.
async function queueCounts(agentCode) {
  await agents.requireListingEditor(agentCode);
  if (appDb.enabled()) return reviewDb.waitingCounts();
  const [forms, revisions] = await Promise.all([
    formListing.listRows(),
    revision.listForAdmin(agentCode)
  ]);
  return {
    forms: forms.filter((r) => r.status !== "revisi" && r.status !== "selesai").length,
    revisions: ((revisions && revisions.rows) || []).filter((r) => r.status === "pending").length
  };
}

module.exports = { listToday, queueCounts };
