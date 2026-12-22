"use strict";

// Which pages each role sees in the menu and may open.
//
// While FEATURE_NAV is off or preview, every signed-in agent can still open
// every page (the API routes keep their own role checks, as before); the
// lists below only decide what the new menu shows to preview users. Once
// FEATURE_NAV=on, a page outside the role's list redirects to Cari Listing
// and that page's own API answers 403.

const agents = require("./agents");
const { FEATURES } = require("./config");

// Every page, in menu order. Super codes (HPSAM, HPELS) get all of them.
const ALL_PAGES = [
  "/",
  "/form-listing",
  "/revisi-listing",
  "/form-listing-review",
  "/revisi-review",
  "/inputlisting",
  "/import-monitor",
  "/activity",
  "/scores",
  "/history",
  "/absen",
  "/closing",
  "/kelola-agen"
];

const AGENT_PAGES = ["/", "/form-listing", "/revisi-listing", "/activity", "/scores", "/history", "/absen"];

const ADMINKANTOR_PAGES = ["/", "/form-listing-review", "/revisi-review", "/inputlisting", "/history"];

// Status admin keeps every page it has today.
const ADMIN_PAGES = [
  "/",
  "/form-listing",
  "/revisi-listing",
  "/form-listing-review",
  "/revisi-review",
  "/inputlisting",
  "/import-monitor",
  "/activity",
  "/scores",
  "/history",
  "/absen"
];

// API routes that only one page uses. They follow that page's access, so a
// hidden page cannot be used by calling its API directly. Routes shared by
// several pages (Cari Listing's revision buttons, review actions) keep only
// their own role checks.
const API_PAGES = {
  "/api/activity": "/activity",
  "/api/activity/check": "/activity",
  "/api/scores": "/scores",
  "/api/history": "/history",
  "/api/attendance/submit": "/absen",
  "/api/form-listing/submit": "/form-listing",
  "/api/form-listing/mine": "/form-listing",
  "/api/form-listing/edit": "/form-listing",
  "/api/import/status": "/import-monitor",
  "/api/import/audit": "/import-monitor",
  "/api/closings": "/closing"
};

function roleOf(agent) {
  if (agents.isSuper(agent)) return "super";
  const status = String((agent && agent.status) || "").toLowerCase().trim();
  if (status === "adminkantor") return "adminkantor";
  if (status === "admin") return "admin";
  return "agent";
}

function pagesFor(agent) {
  const role = roleOf(agent);
  if (role === "super") return ALL_PAGES.slice();
  const pages = (role === "admin" ? ADMIN_PAGES : role === "adminkantor" ? ADMINKANTOR_PAGES : AGENT_PAGES).slice();
  // Closing (admins and CLOSING_AGENT_CODES, default HPHER) and Kelola Agen
  // (AGENT_MANAGER_CODES) follow their own settings, as before.
  if (agents.canInputClosing(agent)) pages.push("/closing");
  if (agents.canManageAgents(agent)) pages.push("/kelola-agen");
  return ALL_PAGES.filter((page) => pages.indexOf(page) >= 0);
}

function enforced() {
  return FEATURES.nav === "on";
}

function canOpenPage(agent, page) {
  if (!enforced() || page === "/") return true;
  return pagesFor(agent).indexOf(page) >= 0;
}

// The page an API route belongs to, or "" for shared routes.
function pageForApi(pathname) {
  return Object.prototype.hasOwnProperty.call(API_PAGES, pathname) ? API_PAGES[pathname] : "";
}

// What /api/me tells the browser about the menu.
function navFor(agent) {
  return {
    mode: agents.featureVisible("nav", agent) ? "new" : "old",
    role: roleOf(agent),
    pages: pagesFor(agent)
  };
}

module.exports = {
  ALL_PAGES,
  roleOf,
  pagesFor,
  enforced,
  canOpenPage,
  pageForApi,
  navFor
};
