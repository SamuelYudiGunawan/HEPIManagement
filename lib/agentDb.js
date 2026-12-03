"use strict";

// MySQL storage for Data Agen and the agent change log.

const db = require("./db");
const appDb = require("./appDb");

const AGENT_TABLE = "hepi_agents";
const AUDIT_TABLE = "hepi_agent_audit";
const AGENT_SELECT = "SELECT agent_code, agent_name, status, phone, active, emails, created_at, updated_at FROM " + AGENT_TABLE;

function splitEmails(value) {
  return String(value || "")
    .toLowerCase()
    .split(/[,;\s]+/)
    .map((email) => email.trim())
    .filter(Boolean);
}

function agentFromDb(row) {
  const emails = splitEmails(row.emails);
  return {
    kode: String(row.agent_code || "").toUpperCase(),
    nama: String(row.agent_name || ""),
    email: emails[0] || "",
    emails,
    status: String(row.status || "").toLowerCase().trim(),
    hp: String(row.phone || ""),
    active: Number(row.active) ? "ya" : "tidak",
    createdAt: db.fromDbDateTime(row.created_at),
    updatedAt: db.fromDbDateTime(row.updated_at)
  };
}

// Same { KODE: agent } map shape the Sheets loader returns.
async function loadAgentMap() {
  const [rows] = await appDb.getPool().query(AGENT_SELECT + " ORDER BY agent_code");
  const map = {};
  rows.forEach((row) => {
    const agent = agentFromDb(row);
    if (agent.kode) map[agent.kode] = agent;
  });
  return map;
}

function toDbRecord(agent) {
  return [
    agent.nama,
    agent.status,
    agent.hp,
    agent.active === "tidak" ? 0 : 1,
    (agent.emails || []).join(",")
  ];
}

function diff(before, after) {
  const changes = {};
  ["nama", "status", "hp", "active"].forEach((key) => {
    if (String(before[key] || "") !== String(after[key] || "")) changes[key] = { from: before[key] || "", to: after[key] || "" };
  });
  const beforeEmails = (before.emails || []).join(",");
  const afterEmails = (after.emails || []).join(",");
  if (beforeEmails !== afterEmails) changes.emails = { from: beforeEmails, to: afterEmails };
  return changes;
}

async function insertAudit(connection, actorCode, agentCode, action, changes) {
  await connection.query(
    "INSERT INTO " + AUDIT_TABLE + " (changed_at, actor_code, agent_code, action, changes) VALUES (?, ?, ?, ?, ?)",
    [db.nowDb(), actorCode, agentCode, action, JSON.stringify(changes)]
  );
}

async function createAgent(actorCode, agent) {
  appDb.getPool();
  return db.withTransaction(async (connection) => {
    const [existing] = await connection.query("SELECT agent_code FROM " + AGENT_TABLE + " WHERE agent_code = ? FOR UPDATE", [agent.kode]);
    if (existing.length) {
      const err = new Error("Kode agen " + agent.kode + " sudah dipakai.");
      err.statusCode = 409;
      throw err;
    }
    const now = db.nowDb();
    await connection.query(
      "INSERT INTO " + AGENT_TABLE + " (agent_code, agent_name, status, phone, active, emails, created_at, updated_at) "
        + "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [agent.kode].concat(toDbRecord(agent), [now, now])
    );
    await insertAudit(connection, actorCode, agent.kode, "create", diff({}, agent));
    return { created: true };
  });
}

async function updateAgent(actorCode, agent) {
  appDb.getPool();
  return db.withTransaction(async (connection) => {
    const [rows] = await connection.query(AGENT_SELECT + " WHERE agent_code = ? FOR UPDATE", [agent.kode]);
    if (!rows.length) {
      const err = new Error("Agen " + agent.kode + " tidak ditemukan.");
      err.statusCode = 404;
      throw err;
    }
    const before = agentFromDb(rows[0]);
    const changes = diff(before, agent);
    if (!Object.keys(changes).length) return { changed: false, before };
    await connection.query(
      "UPDATE " + AGENT_TABLE + " SET agent_name = ?, status = ?, phone = ?, active = ?, emails = ?, updated_at = ? "
        + "WHERE agent_code = ?",
      toDbRecord(agent).concat([db.nowDb(), agent.kode])
    );
    await insertAudit(connection, actorCode, agent.kode, "update", changes);
    return { changed: true, before, changes };
  });
}

async function listAudit(agentCode, limit) {
  const params = [];
  let where = "";
  if (agentCode) {
    where = " WHERE agent_code = ?";
    params.push(agentCode);
  }
  params.push(Math.max(1, Math.min(200, Number(limit) || 50)));
  const [rows] = await appDb.getPool().query(
    "SELECT changed_at, actor_code, agent_code, action, changes FROM " + AUDIT_TABLE + where
      + " ORDER BY id DESC LIMIT ?",
    params
  );
  return rows.map((row) => {
    let changes = {};
    try { changes = JSON.parse(row.changes || "{}"); } catch (e) { changes = {}; }
    return {
      changedAt: db.fromDbDateTime(row.changed_at),
      actorCode: String(row.actor_code || ""),
      agentCode: String(row.agent_code || ""),
      action: String(row.action || ""),
      changes
    };
  });
}

module.exports = {
  splitEmails,
  loadAgentMap,
  createAgent,
  updateAgent,
  listAudit
};
