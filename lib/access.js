"use strict";

// Which pages each role sees in the menu and may open.
//
// While FEATURE_NAV is off or preview, every signed-in agent can still open
// every page (the API routes keep their own role checks, as before); the
// lists below only decide what the new menu shows to preview users. Once
// FEATURE_NAV=on, a page outside the role's list redirects to Cari Listing
// and that page's own API answers 403.

const agents = require("./agents");
const ai = require("./aiClient");
const claude = require("./claudeClient");
const { FEATURES } = require("./config");
const extraDb = require("./extraDb");

// Every page, in menu order. Super codes (HPSAM, HPELS) get all of them.
const ALL_PAGES = [
  "/",
  "/pengingat",
  "/pengumuman",
  "/dashboard",
  "/peta",
  "/favorit",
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
  "/kalkulator",
  "/target",
  "/coach",
  "/activity",
  "/log-harian",
  "/log-harian/form",
  "/scores",
  "/history",
  "/absen",
  "/closing",
  "/koreksi",
  "/pengaturan",
  "/kelola-agen",
  "/saran"
];

// Pages of features that have their own switch (FEATURE_LEADS, FEATURE_BUYER,
// and so on) and need the MySQL tables, except where needsDb is false. They
// are new, so they are checked even while FEATURE_NAV is off: nobody can
// open one before its feature is released to them.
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
  "/saran": { feature: "saran", roles: ["agent", "adminkantor", "admin", "super"] },
  // Calculates in the browser only: no table behind it.
  "/kalkulator": { feature: "kalkulator", roles: ["agent", "adminkantor", "admin", "super"], needsDb: false },
  // Everyone reads the announcements meant for them; super codes write them.
  "/pengumuman": { feature: "pengumuman", roles: ["agent", "adminkantor", "admin", "super"] },
  "/pengingat": { feature: "pengingat", roles: ["agent", "adminkantor", "admin", "super"] },
  // Everyone who has Cari Listing.
  "/peta": { feature: "peta", roles: ["agent", "adminkantor", "admin", "super"] },
  // Each agent's own list, for whoever offers listings to buyers.
  "/favorit": { feature: "favorit", roles: ["agent", "admin", "super"] },
  // Each agent's own goal; super codes can only unlock another agent's total.
  "/target": { feature: "target", roles: ["agent", "admin", "super"] },
  "/coach": { feature: "coach", needs: "target", roles: ["agent", "admin", "super"] },
  "/dashboard": { feature: "dashboard", roles: ["super"] },
  "/pengaturan": { feature: "pengaturan", roles: ["super"] },
  "/koreksi": { feature: "koreksi", roles: ["super"] }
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
  "/api/form-listing/rapikan": "/form-listing",
  "/api/import/status": "/import-monitor",
  "/api/import/audit": "/import-monitor",
  "/api/closings": "/closing",
  "/api/closings/recent": "/closing",
  "/api/closings/nilai": "/closing",
  "/api/target": "/target",
  "/api/target/kunci": "/target",
  "/api/target/ubah": "/target",
  "/api/target/hitung": "/target",
  "/api/target/buka-kunci": "/target",
  "/api/coach": "/coach",
  "/api/coach/kirim": "/coach",
  "/api/coach/wawancara": "/coach",
  "/api/coach/pakai": "/coach",
  "/api/coach/hapus": "/coach",
  "/api/log-harian": "/log-harian",
  "/api/log-harian/submit": "/log-harian",
  "/api/log-harian/delete": "/log-harian",
  "/api/pemilik": "/pemilik",
  "/api/pemilik/save": "/pemilik",
  "/api/leads": "/leads",
  "/api/leads/get": "/leads",
  "/api/leads/save": "/leads",
  "/api/leads/baca": "/leads",
  "/api/leads/hot": "/leads",
  "/api/leads/status": "/leads",
  "/api/leads/note": "/leads",
  "/api/leads/delete": "/leads",
  "/api/leads/link": "/leads",
  "/api/leads/unlink": "/leads",
  "/api/jadwal": "/jadwal",
  "/api/jadwal/save": "/jadwal",
  "/api/jadwal/baca": "/jadwal",
  "/api/jadwal/status": "/jadwal",
  "/api/jadwal/delete": "/jadwal",
  "/api/jadwal/listing-search": "/jadwal",
  "/api/kalender/connect": "/jadwal",
  "/api/kalender/disconnect": "/jadwal",
  "/api/pengumuman": "/pengumuman",
  "/api/pengumuman/save": "/pengumuman",
  "/api/pengumuman/delete": "/pengumuman",
  "/api/pengumuman/read": "/pengumuman",
  "/api/pengumuman/readers": "/pengumuman",
  "/api/pengingat": "/pengingat",
  "/api/peta/areas": "/peta",
  "/api/peta/point": "/peta",
  "/api/dashboard": "/dashboard",
  "/api/dashboard/ringkasan": "/dashboard",
  "/api/saran": "/saran",
  "/api/saran/submit": "/saran",
  "/api/saran/status": "/saran",
  "/api/favorit": "/favorit",
  "/api/favorit/ids": "/favorit",
  "/api/favorit/set": "/favorit",
  "/api/pengaturan": "/pengaturan",
  "/api/pengaturan/skor": "/pengaturan",
  "/api/pengaturan/meeting": "/pengaturan",
  "/api/koreksi": "/koreksi",
  "/api/koreksi/get": "/koreksi",
  "/api/koreksi/aktivitas": "/koreksi",
  "/api/koreksi/absen": "/koreksi",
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
  return !!spec && (spec.needsDb === false || extraDb.enabled())
    && spec.roles.indexOf(role || roleOf(agent)) >= 0
    && agents.featureVisible(spec.feature, agent)
    && (!spec.needs || agents.featureVisible(spec.needs, agent));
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
// extra fields (Tambah Listing's owner fields, Cari Listing's Pemilik, KPR
// and TERSEWA buttons).
function featuresFor(agent) {
  // Client and listing data only ever goes to Claude, so these need its key.
  const withClaude = (name) => claude.ready() && agents.featureVisible(name, agent);
  return {
    leads: featurePageAllowed(agent, "/leads"),
    buyer: featurePageAllowed(agent, "/kebutuhan"),
    survey: featurePageAllowed(agent, "/jadwal"),
    pemilik: featurePageAllowed(agent, "/pemilik"),
    adminLog: featurePageAllowed(agent, "/log-harian"),
    saran: featurePageAllowed(agent, "/saran"),
    kalkulator: featurePageAllowed(agent, "/kalkulator"),
    pengumuman: featurePageAllowed(agent, "/pengumuman"),
    pengingat: featurePageAllowed(agent, "/pengingat"),
    peta: featurePageAllowed(agent, "/peta"),
    dashboard: featurePageAllowed(agent, "/dashboard"),
    favorit: featurePageAllowed(agent, "/favorit"),
    pengaturan: featurePageAllowed(agent, "/pengaturan"),
    koreksi: featurePageAllowed(agent, "/koreksi"),
    target: featurePageAllowed(agent, "/target"),
    coach: featurePageAllowed(agent, "/coach"),
    // "Isi filter dengan AI" on Cari Listing, once an AI is set up.
    filterAi: ai.ready() && agents.featureVisible("filterAi", agent),
    // Parts of pages, each with its own switch.
    tanyaLeads: withClaude("tanyaLeads") && featurePageAllowed(agent, "/leads"),
    catatAi: withClaude("catatAi") && extraDb.enabled(),
    rapikanListing: withClaude("rapikanListing"),
    cekRevisi: withClaude("cekRevisi"),
    ringkasanAi: withClaude("ringkasanAi") && featurePageAllowed(agent, "/dashboard"),
    // Not a page of its own: the TERSEWA button on Cari Listing's Sewa
    // listings. Without the table those keep the SOLD button.
    tersewa: extraDb.enabled() && agents.featureVisible("tersewa", agent)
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
