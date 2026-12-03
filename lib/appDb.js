"use strict";

// Storage switch and bulk import/export for the app-data tables (agents,
// form listings, revisions, notifications, push subscriptions, reminders).
// Activity and attendance keep their own ACTIVITY_STORAGE switch.

const db = require("./db");

const TABLES = {
  agents: {
    table: "hepi_agents",
    columns: ["agent_code", "agent_name", "status", "phone", "active", "emails", "created_at", "updated_at"],
    orderBy: "agent_code"
  },
  agentAudit: {
    table: "hepi_agent_audit",
    columns: ["changed_at", "actor_code", "agent_code", "action", "changes"],
    orderBy: "id"
  },
  formListings: {
    table: "hepi_form_listings",
    columns: [
      "file_id", "tanggal", "agent_code", "agent_name", "form_file_id", "form_file_name", "form_mime",
      "property_file_id", "narasi", "status", "feedback", "created_at", "updated_at", "folder_link", "judul"
    ],
    select: { tanggal: "DATE_FORMAT(tanggal, '%Y-%m-%d')" },
    orderBy: "created_at, file_id"
  },
  revisions: {
    table: "hepi_listing_revisions",
    columns: [
      "revision_id", "file_id", "nama_listing", "agent_code", "agent_name", "perubahan", "foto_baru_id",
      "catatan", "status", "feedback", "created_at", "updated_at", "narasi"
    ],
    orderBy: "created_at, revision_id"
  },
  notifications: {
    table: "hepi_notifications",
    columns: ["notification_id", "agent_code", "title", "body", "url", "created_at"],
    orderBy: "id"
  },
  pushSubscriptions: {
    table: "hepi_push_subscriptions",
    columns: ["endpoint_hash", "agent_code", "endpoint", "p256dh", "auth", "user_agent", "created_at"],
    orderBy: "id"
  },
  activityReminders: {
    table: "hepi_activity_reminders",
    columns: ["reminder_date", "agent_code", "sent_at"],
    select: { reminder_date: "DATE_FORMAT(reminder_date, '%Y-%m-%d')" },
    orderBy: "reminder_date, agent_code"
  }
};

// Kept in backups. Notifications and reminders are short-lived and are
// left out on purpose.
const BACKUP_SECTIONS = ["agents", "agentAudit", "formListings", "revisions", "pushSubscriptions"];

function enabled() {
  return String(process.env.APP_DATA_STORAGE || "sheets").trim().toLowerCase() === "mysql";
}

function getPool() {
  if (!enabled()) throw new Error("APP_DATA_STORAGE is not set to mysql.");
  return db.getPool();
}

async function checkSchema() {
  const pool = getPool();
  for (const key of Object.keys(TABLES)) {
    await pool.query("SELECT 1 FROM " + TABLES[key].table + " LIMIT 0");
  }
}

function selectSql(spec) {
  const fields = spec.columns.map((column) => {
    const expr = spec.select && spec.select[column];
    return expr ? expr + " AS " + column : column;
  });
  return "SELECT " + fields.join(", ") + " FROM " + spec.table + " ORDER BY " + spec.orderBy;
}

async function exportRows(sections) {
  const pool = getPool();
  const result = {};
  for (const key of sections || BACKUP_SECTIONS) {
    const [rows] = await pool.query(selectSql(TABLES[key]));
    result[key] = rows.map((row) => {
      const out = {};
      TABLES[key].columns.forEach((column) => { out[column] = row[column] == null ? null : row[column]; });
      return out;
    });
  }
  return result;
}

function makeInsertSql(table, columns, count) {
  const rowMarks = "(" + columns.map(() => "?").join(", ") + ")";
  return "INSERT INTO " + table + " (" + columns.join(", ") + ") VALUES "
    + Array.from({ length: count }, () => rowMarks).join(", ");
}

async function tableCount(connection, table) {
  const [rows] = await connection.query("SELECT COUNT(*) AS row_count FROM " + table);
  return Number(rows[0].row_count || 0);
}

// Writes every given section inside one transaction. All destination tables
// must be empty, so a repeated run can never duplicate or overwrite data.
async function importRows(sections) {
  getPool();
  const keys = Object.keys(sections || {}).filter((key) => Array.isArray(sections[key]));
  keys.forEach((key) => {
    if (!TABLES[key]) throw new Error("Unknown table section: " + key);
  });
  return db.withTransaction(async (connection) => {
    for (const key of keys) {
      if (await tableCount(connection, TABLES[key].table)) {
        throw new Error("Import stopped: table " + TABLES[key].table + " is not empty. Existing data was left unchanged.");
      }
    }
    const counts = {};
    const chunkSize = 100;
    for (const key of keys) {
      const spec = TABLES[key];
      const rows = sections[key];
      for (let offset = 0; offset < rows.length; offset += chunkSize) {
        const chunk = rows.slice(offset, offset + chunkSize);
        const values = [];
        chunk.forEach((row) => {
          spec.columns.forEach((column) => { values.push(row[column] === undefined ? null : row[column]); });
        });
        await connection.query(makeInsertSql(spec.table, spec.columns, chunk.length), values);
      }
      counts[key] = await tableCount(connection, spec.table);
      if (counts[key] !== rows.length) {
        throw new Error("Import row count for " + spec.table + " does not match the source.");
      }
    }
    return counts;
  });
}

module.exports = {
  TABLES,
  BACKUP_SECTIONS,
  enabled,
  getPool,
  checkSchema,
  exportRows,
  importRows
};
