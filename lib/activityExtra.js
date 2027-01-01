"use strict";

// "Lead baru" on Aktivitas (FEATURE_TARGET): filled in with the daily activity
// and only used by Target. It lives in its own table, so the scores, Google
// Sheets and older imports never see it. Every function here answers with
// nothing when the table is not available.

const activityDb = require("./activityDb");
const db = require("./db");
const extraDb = require("./extraDb");

const TABLE = extraDb.TABLES.activityExtra.table;

function enabled() {
  return extraDb.enabled() && activityDb.enabled();
}

// With a connection inside a transaction the row stays locked until it ends.
async function leadOn(dateKey, kode, connection) {
  if (!enabled()) return null;
  const [rows] = await (connection || extraDb.getPool()).query(
    "SELECT lead_count FROM " + TABLE + " WHERE activity_date = ? AND agent_code = ?" + (connection ? " FOR UPDATE" : ""), [dateKey, kode]
  );
  return rows.length ? Number(rows[0].lead_count) : null;
}

async function saveLead(connection, dateKey, kode, lead) {
  await connection.query(
    "INSERT INTO " + TABLE + " (activity_date, agent_code, lead_count, updated_at) VALUES (?, ?, ?, ?)"
      + " ON DUPLICATE KEY UPDATE lead_count = VALUES(lead_count), updated_at = VALUES(updated_at)",
    [dateKey, kode, lead, db.nowDb()]
  );
}

// A day on which an agent only had leads is filled in too.
async function agentsWithLeads(dateKey) {
  if (!enabled()) return [];
  const [rows] = await extraDb.getPool().query("SELECT agent_code FROM " + TABLE + " WHERE activity_date = ? AND lead_count <> 0", [dateKey]);
  return rows.map((row) => String(row.agent_code || "").toUpperCase().trim());
}

module.exports = { enabled, leadOn, saveLead, agentsWithLeads };
