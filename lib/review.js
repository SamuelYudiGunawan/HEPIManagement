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
  return waitingCounts();
}

// The same for the server itself (the weekly summary).
async function waitingCounts() {
  if (appDb.enabled()) return reviewDb.waitingCounts();
  const [forms, revisions] = await Promise.all([formListing.listRows(), revision.listRows()]);
  return {
    forms: forms.filter((r) => r.status !== "revisi" && r.status !== "selesai").length,
    revisions: revisions.filter((r) => r.status === "pending").length
  };
}

// Status and times of the requests, for the dashboard (see reviewDb.timings).
async function timings(since) {
  if (appDb.enabled()) return reviewDb.timings(since);
  const [forms, revisions] = await Promise.all([formListing.listRows(), revision.listRows()]);
  const pick = (r) => ({ status: r.status, dateCreated: r.dateCreated, dateUpdated: r.dateUpdated });
  return { forms: forms.map(pick), revisions: revisions.map(pick) };
}

// Feedback and cancelled revisions the agent still has to see to, for
// Pengingat (see reviewDb.answeredFor).
async function answeredFor(agentCode, since) {
  if (appDb.enabled()) return reviewDb.answeredFor(agentCode, since);
  const [forms, revisions] = await Promise.all([
    formListing.listRows(agentCode),
    revision.listRows({ agentCode })
  ]);
  const newest = {};
  revisions.forEach((r) => {
    const at = dates.dateCreatedMs(r.dateCreated);
    if (!(newest[r.fileId] > at)) newest[r.fileId] = at;
  });
  return {
    forms: forms.filter((r) => r.status === "revisi")
      .map((r) => ({ id: r.fileId, judul: r.judul, feedback: r.feedback, dateUpdated: r.dateUpdated })),
    revisions: revisions.filter((r) => r.status === "revisi" || (r.status === "dibatalkan" && r.feedback
      && dates.dateCreatedMs(r.dateUpdated) >= since.getTime() && newest[r.fileId] === dates.dateCreatedMs(r.dateCreated)))
      .map((r) => ({ id: r.revisionId, namaListing: r.namaListing, status: r.status, feedback: r.feedback, dateUpdated: r.dateUpdated }))
  };
}

module.exports = {
  waitingCounts, listToday, queueCounts, timings, answeredFor };
