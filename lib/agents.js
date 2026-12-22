"use strict";

const sheets = require("./sheets");
const appDb = require("./appDb");
const agentDb = require("./agentDb");
const { SHEET_NAMES, AGENT_MANAGER_CODES, CLOSING_AGENT_CODES, SUPER_CODES, PREVIEW_CODES, FEATURES } = require("./config");
const { normalizePhone_ } = require("./parser");

let agentCache = { at: 0, data: null };
let agentLoadPromise = null;
const AGENT_TTL = 30 * 1000;

function invalidateAgents() {
  agentCache = { at: 0, data: null };
}

async function getAgentDataFromSheet(force) {
  if (!force && agentCache.data && Date.now() - agentCache.at < AGENT_TTL) {
    return agentCache.data;
  }
  // Several pages call /api/me, /api/listings and notification/push setup at
  // nearly the same time. Share one cold refresh instead of sending one
  // identical Sheets read per request (especially noticeable on Android).
  if (agentLoadPromise) return agentLoadPromise;
  agentLoadPromise = (async function() {
    const agents = appDb.enabled() ? await agentDb.loadAgentMap() : await loadAgentMapFromSheet();
    agentCache = { at: Date.now(), data: agents };
    return agents;
  })().finally(function() {
    agentLoadPromise = null;
  });
  return agentLoadPromise;
}

async function loadAgentMapFromSheet() {
  await sheets.ensureAgentSheet();
  const values = await sheets.getValues(SHEET_NAMES.AGENTS, "A2:G");
  const agents = {};
  for (let i = 0; i < values.length; i++) {
    const row = values[i] || [];
    const kode = String(row[0] || "").toUpperCase().trim();
    const nama = String(row[1] || "").trim();
    const status = String(row[3] || "").toLowerCase().trim();
    const hp = normalizePhone_(row[4]);
    const active = String(row[5] || "ya").trim().toLowerCase();
    const emails = String(row[6] || "")
      .toLowerCase()
      .split(/[,;\n]+/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (!kode) continue;
    agents[kode] = { kode, nama, email: emails[0] || "", emails, status, hp, active, rowNumber: i + 2 };
  }
  return agents;
}

async function findAgentByEmail(email) {
  const normalized = String(email || "").toLowerCase().trim();
  if (!normalized) return null;
  const agentsMap = await getAgentDataFromSheet();
  // If an email was left on an old, inactive agent as well, the active
  // agent wins regardless of row or code order.
  const matches = Object.keys(agentsMap).filter((k) => agentsMap[k].emails.includes(normalized));
  const kode = matches.find((k) => isAgentActive(agentsMap[k])) || matches[0];
  return kode ? agentsMap[kode] : null;
}

async function requireAgent(agentCode) {
  agentCode = String(agentCode || "").toUpperCase().trim();
  const agentsMap = await getAgentDataFromSheet();
  const agent = agentsMap[agentCode];
  if (!agent || !isAgentActive(agent)) {
    const err = new Error("Login dulu.");
    err.statusCode = 401;
    throw err;
  }
  return agent;
}

function codeOf(agentOrCode) {
  return String((agentOrCode && agentOrCode.kode) || (typeof agentOrCode === "string" ? agentOrCode : "") || "")
    .toUpperCase().trim();
}

// SUPER_CODES (default HPSAM, HPELS) see every menu and may do what an admin
// or adminkantor can. Only while FEATURE_NAV is preview or on, so a deploy
// with FEATURE_NAV=off leaves every permission exactly as it was.
function isSuper(agentOrCode) {
  if (FEATURES.nav === "off") return false;
  const kode = codeOf(agentOrCode);
  return !!kode && SUPER_CODES.indexOf(kode) >= 0;
}

// Sees a feature: everyone when it is on, PREVIEW_CODES when in preview.
function featureVisible(feature, agentOrCode) {
  const mode = FEATURES[feature] || "off";
  if (mode === "on") return true;
  if (mode !== "preview") return false;
  const kode = codeOf(agentOrCode);
  return !!kode && PREVIEW_CODES.indexOf(kode) >= 0;
}

// Status admin, or a super code: may mark any listing SOLD and stays in
// during maintenance mode.
function hasAdminPowers(agent) {
  return String((agent && agent.status) || "").toLowerCase().trim() === "admin" || isSuper(agent);
}

async function requireAdmin(agentCode) {
  const agent = await requireAgent(agentCode);
  if (!hasAdminPowers(agent)) {
    const err = new Error("Hanya admin yang bisa akses.");
    err.statusCode = 403;
    throw err;
  }
  return agent;
}

function isListingEditor(agent) {
  const status = String((agent && agent.status) || "").toLowerCase().trim();
  return status === "admin" || status === "adminkantor" || isSuper(agent);
}

function canManageHot(agent) {
  const kode = String((agent && agent.kode) || "").toUpperCase().trim();
  return kode === "HPSAM" || kode === "HPELS";
}

async function requireHotManager(agentCode) {
  const agent = await requireAgent(agentCode);
  if (!canManageHot(agent)) {
    const err = new Error("Hanya agen HPSAM dan HPELS yang bisa mengelola tanda HOT.");
    err.statusCode = 403;
    throw err;
  }
  return agent;
}

// A few listing-housekeeping actions (reassigning the owning agent, taking
// a listing down) are deliberately adminkantor-only, not admin — mirrors
// the same asymmetry already used for revision-request ownership bypass.
async function requireAdminKantor(agentCode) {
  const agent = await requireAgent(agentCode);
  if (String(agent.status || "").toLowerCase().trim() !== "adminkantor") {
    const err = new Error("Hanya adminkantor yang bisa akses.");
    err.statusCode = 403;
    throw err;
  }
  return agent;
}

async function requireListingEditor(agentCode) {
  const agent = await requireAgent(agentCode);
  if (!isListingEditor(agent)) {
    const err = new Error("Hanya admin atau adminkantor yang bisa akses.");
    err.statusCode = 403;
    throw err;
  }
  return agent;
}

// Kelola Agen is limited to the codes in AGENT_MANAGER_CODES (default HPSAM).
function canManageAgents(agentOrCode) {
  const kode = String((agentOrCode && agentOrCode.kode) || agentOrCode || "").toUpperCase().trim();
  return !!kode && (AGENT_MANAGER_CODES.indexOf(kode) >= 0 || isSuper(kode));
}

// Closing is filled in by admins and the codes in CLOSING_AGENT_CODES
// (default HPHER).
function canInputClosing(agent) {
  const kode = String((agent && agent.kode) || "").toUpperCase().trim();
  const status = String((agent && agent.status) || "").toLowerCase().trim();
  return status === "admin" || (!!kode && CLOSING_AGENT_CODES.indexOf(kode) >= 0) || isSuper(kode);
}

async function requireClosingAccess(agentCode) {
  const agent = await requireAgent(agentCode);
  if (!canInputClosing(agent)) {
    const err = new Error("Hanya admin dan " + CLOSING_AGENT_CODES.join("/") + " yang bisa akses Closing.");
    err.statusCode = 403;
    throw err;
  }
  return agent;
}

async function requireAgentManager(agentCode) {
  const agent = await requireAgent(agentCode);
  if (!canManageAgents(agent)) {
    const err = new Error("Hanya " + AGENT_MANAGER_CODES.join("/") + " yang bisa mengelola agen.");
    err.statusCode = 403;
    throw err;
  }
  return agent;
}

function isAgentActive(agent) {
  const active = String((agent && agent.active) || "ya").trim().toLowerCase();
  return active !== "tidak" && active !== "no" && active !== "n" && active !== "nonaktif";
}

async function listActiveAgents() {
  const agents = await getAgentDataFromSheet();
  const list = [];
  Object.keys(agents).forEach((kode) => {
    const a = agents[kode];
    if (!isAgentActive(a)) return;
    list.push({
      kode: a.kode,
      nama: a.nama || a.kode,
      hp: a.hp || ""
    });
  });
  list.sort((a, b) => String(a.nama).localeCompare(String(b.nama), "id"));
  return list;
}

module.exports = {
  invalidateAgents,
  getAgentDataFromSheet,
  findAgentByEmail,
  requireAgent,
  requireAdmin,
  requireAdminKantor,
  isSuper,
  featureVisible,
  hasAdminPowers,
  isListingEditor,
  canManageHot,
  requireHotManager,
  requireListingEditor,
  canManageAgents,
  requireAgentManager,
  canInputClosing,
  requireClosingAccess,
  isAgentActive,
  listActiveAgents
};
