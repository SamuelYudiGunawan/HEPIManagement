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
const extraDb = require("./extraDb");

// Every page, in menu order. Super codes (HPSAM, HPELS) get all of them.
const ALL_PAGES = [
  "/",
  "/form-listing",
  "/revisi-listing",
  "/form-listing-review",
  "/revisi-review",
  "/inputlisting",
  "/import-monitor",
  "/leads",
  "/kebutuhan",
  "/jadwal",
  "/pemilik",
  "/activity",
  "/log-harian",
  "/log-harian/form",
  "/scores",
  "/history",
  "/absen",
  "/closing",
  "/kelola-agen",
  "/saran"
];

// Pages of features that have their own switch (FEATURE_LEADS, FEATURE_BUYER,
// FEATURE_SURVEY, FEATURE_PEMILIK, FEATURE_ADMIN_LOG, FEATURE_SARAN) and need the MySQL
// tables. They are
// new, so they are checked even while FEATURE_NAV is off: nobody can open
// one before its feature is released to them.
const FEATURE_PAGES = {
  "/leads": { feature: "leads", roles: ["agent", "admin", "super"] },
  "/kebutuhan": { feature: "buyer", roles: ["agent", "admin", "super"] },
  "/jadwal": { feature: "survey", roles: ["agent", "admin", "super"] },
  "/pemilik": { feature: "pemilik", roles: ["agent", "admin", "super"] },
  "/log-harian": { feature: "adminLog", roles: ["adminkantor", "super"] },
  // The adminkantor form as they see it, for super codes to look at. It
  // cannot be sent from there.
  "/log-harian/form": { feature: "adminLog", roles: ["super"] },
  // Everyone may send a saran; super codes also read them all.
  "/saran": { feature: "saran", roles: ["agent", "adminkantor", "admin", "super"] }
};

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
  "/api/closings": "/closing",
  "/api/log-harian": "/log-harian",
  "/api/log-harian/submit": "/log-harian",
  "/api/log-harian/delete": "/log-harian",
  "/api/pemilik": "/pemilik",
  "/api/pemilik/save": "/pemilik",
  "/api/leads": "/leads",
  "/api/leads/get": "/leads",
  "/api/leads/save": "/leads",
  "/api/leads/hot": "/leads",
  "/api/leads/status": "/leads",
  "/api/leads/note": "/leads",
  "/api/leads/delete": "/leads",
  "/api/leads/link": "/leads",
  "/api/leads/unlink": "/leads",
  "/api/leads/listing-search": "/leads",
  "/api/jadwal": "/jadwal",
  "/api/jadwal/save": "/jadwal",
  "/api/jadwal/status": "/jadwal",
  "/api/jadwal/delete": "/jadwal",
  "/api/jadwal/listing-search": "/jadwal",
  "/api/kalender/connect": "/jadwal",
  "/api/kalender/disconnect": "/jadwal",
  "/api/saran": "/saran",
  "/api/saran/submit": "/saran",
  "/api/kebutuhan": "/kebutuhan",
  "/api/kebutuhan/get": "/kebutuhan",
  "/api/kebutuhan/save": "/kebutuhan",
  "/api/kebutuhan/status": "/kebutuhan",
  "/api/kebutuhan/extend": "/kebutuhan",
  "/api/kebutuhan/delete": "/kebutuhan",
  "/api/kebutuhan/matches": "/kebutuhan"
};

function roleOf(agent) {
  if (agents.isSuper(agent)) return "super";
  const status = String((agent && agent.status) || "").toLowerCase().trim();
  if (status === "adminkantor") return "adminkantor";
  if (status === "admin") return "admin";
  return "agent";
}

function featurePageAllowed(agent, page, role) {
  const spec = FEATURE_PAGES[page];
  return !!spec && extraDb.enabled() && spec.roles.indexOf(role || roleOf(agent)) >= 0
    && agents.featureVisible(spec.feature, agent);
}

function pagesFor(agent) {
  const role = roleOf(agent);
  let pages;
  if (role === "super") {
    pages = ALL_PAGES.filter((page) => !FEATURE_PAGES[page]);
  } else {
    pages = (role === "admin" ? ADMIN_PAGES : role === "adminkantor" ? ADMINKANTOR_PAGES : AGENT_PAGES).slice();
    // Closing (admins and CLOSING_AGENT_CODES, default HPHER) and Kelola Agen
    // (AGENT_MANAGER_CODES) follow their own settings, as before.
    if (agents.canInputClosing(agent)) pages.push("/closing");
    if (agents.canManageAgents(agent)) pages.push("/kelola-agen");
  }
  Object.keys(FEATURE_PAGES).forEach((page) => {
    if (featurePageAllowed(agent, page, role)) pages.push(page);
  });
  // Adminkantor who use Log Harian no longer have Aktivitas.
  if (role === "adminkantor" && pages.indexOf("/log-harian") >= 0) {
    pages = pages.filter((page) => page !== "/activity");
  }
  return ALL_PAGES.filter((page) => pages.indexOf(page) >= 0);
}

function enforced() {
  return FEATURES.nav === "on";
}

function canOpenPage(agent, page) {
  if (FEATURE_PAGES[page]) return featurePageAllowed(agent, page);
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

// Which of the switched features this agent has, for the pages that show
// extra fields (Tambah Listing's owner fields, Cari Listing's Pemilik button).
function featuresFor(agent) {
  return {
    leads: featurePageAllowed(agent, "/leads"),
    buyer: featurePageAllowed(agent, "/kebutuhan"),
    survey: featurePageAllowed(agent, "/jadwal"),
    pemilik: featurePageAllowed(agent, "/pemilik"),
    adminLog: featurePageAllowed(agent, "/log-harian"),
    saran: featurePageAllowed(agent, "/saran")
  };
}

module.exports = {
  ALL_PAGES,
  roleOf,
  pagesFor,
  enforced,
  canOpenPage,
  pageForApi,
  navFor,
  featuresFor
};
