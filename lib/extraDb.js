"use strict";

// MySQL tables for Log Harian, Pemilik and Leads:
//
//   hepi_admin_daily_log  one Log Harian per adminkantor per day
//   hepi_listing_owners   owner name and phone of a listing (or of a Tambah
//                         Listing submission that is not a listing yet)
//   hepi_leads            an agent's buyers and renters
//   hepi_lead_notes       a lead's timeline (notes and status changes)
//   hepi_lead_listings    listings offered to a lead
//   hepi_agent_prefs      an agent's own settings kept on the server (the
//                         "Kontak saya di narasi" text)
//
// They are created at startup when missing (ensureSchema; the same SQL is in
// database/work-schema.sql for a manual import). These features need MySQL:
// without it, or if the tables cannot be created, enabled() stays false and
// the pages say so instead of showing a form.

const db = require("./db");

function mysqlInUse() {
  return ["LISTING_STORAGE", "APP_DATA_STORAGE", "ACTIVITY_STORAGE"]
    .some((name) => String(process.env[name] || "").trim().toLowerCase() === "mysql");
}

const TABLE_OPTIONS = ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

// Backup sections, in restore order.
const TABLES = {
  adminLog: {
    table: "hepi_admin_daily_log",
    columns: ["id", "log_date", "agent_code", "agent_name", "jam_masuk", "jam_keluar", "aktivitas", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_admin_daily_log ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " log_date DATE NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " agent_name VARCHAR(160) NOT NULL DEFAULT '',"
      + " jam_masuk CHAR(5) NOT NULL,"
      + " jam_keluar CHAR(5) NOT NULL,"
      + " aktivitas TEXT NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " UNIQUE KEY ux_hepi_admin_daily_log_day (log_date, agent_code),"
      + " KEY ix_hepi_admin_daily_log_agent (agent_code, log_date)"
      + TABLE_OPTIONS
  },
  owners: {
    table: "hepi_listing_owners",
    columns: ["ref_type", "ref_id", "owner_name", "owner_hp", "updated_by", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_listing_owners ("
      + " ref_type VARCHAR(8) CHARACTER SET ascii NOT NULL,"
      + " ref_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
      + " owner_name VARCHAR(160) NOT NULL DEFAULT '',"
      + " owner_hp VARCHAR(32) NOT NULL DEFAULT '',"
      + " updated_by VARCHAR(32) NOT NULL DEFAULT '',"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (ref_type, ref_id)"
      + TABLE_OPTIONS
  },
  leads: {
    table: "hepi_leads",
    columns: [
      "id", "agent_code", "nama", "hp", "sumber", "kebutuhan", "tipe", "area",
      "budget_min", "budget_max", "kamar_tidur", "catatan", "status", "is_hot",
      "next_followup", "created_at", "updated_at"
    ],
    sql: "CREATE TABLE IF NOT EXISTS hepi_leads ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " nama VARCHAR(160) NOT NULL,"
      + " hp VARCHAR(32) NOT NULL DEFAULT '',"
      + " sumber VARCHAR(64) NOT NULL DEFAULT '',"
      + " kebutuhan VARCHAR(8) NOT NULL DEFAULT '',"
      + " tipe VARCHAR(64) NOT NULL DEFAULT '',"
      + " area VARCHAR(160) NOT NULL DEFAULT '',"
      + " budget_min BIGINT UNSIGNED NULL,"
      + " budget_max BIGINT UNSIGNED NULL,"
      + " kamar_tidur VARCHAR(8) NOT NULL DEFAULT '',"
      + " catatan TEXT NOT NULL,"
      + " status VARCHAR(16) NOT NULL DEFAULT 'baru',"
      + " is_hot TINYINT(1) NOT NULL DEFAULT 0,"
      + " next_followup DATE NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_leads_agent (agent_code, updated_at),"
      + " KEY ix_hepi_leads_followup (next_followup, agent_code)"
      + TABLE_OPTIONS
  },
  leadNotes: {
    table: "hepi_lead_notes",
    columns: ["id", "lead_id", "agent_code", "kind", "note", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_lead_notes ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " lead_id BIGINT UNSIGNED NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " kind VARCHAR(16) NOT NULL DEFAULT 'note',"
      + " note TEXT NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_lead_notes_lead (lead_id, created_at)"
      + TABLE_OPTIONS
  },
  leadListings: {
    table: "hepi_lead_listings",
    columns: ["lead_id", "file_id", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_lead_listings ("
      + " lead_id BIGINT UNSIGNED NOT NULL,"
      + " file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (lead_id, file_id),"
      + " KEY ix_hepi_lead_listings_file (file_id)"
      + TABLE_OPTIONS
  },
  prefs: {
    table: "hepi_agent_prefs",
    columns: ["agent_code", "contact_template", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_agent_prefs ("
      + " agent_code VARCHAR(32) NOT NULL,"
      + " contact_template TEXT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (agent_code)"
      + TABLE_OPTIONS
  }
};

let available = false;

function enabled() {
  return available;
}

function getPool() {
  return db.getPool();
}

// Never throws: on failure the three features stay unavailable and the rest
// of the app runs as before.
async function ensureSchema(log) {
  if (!mysqlInUse()) {
    available = false;
    return { ok: false, reason: "mysql not in use" };
  }
  try {
    for (const key of Object.keys(TABLES)) await db.getPool().query(TABLES[key].sql);
    available = true;
  } catch (err) {
    available = false;
    if (log && log.warn) {
      log.warn({ err: err && err.message }, "Log Harian / Pemilik / Leads tables could not be created; these features stay off.");
    }
  }
  return { ok: available };
}

function unavailableError() {
  const err = new Error("Fitur ini butuh database MySQL. Hubungi admin.");
  err.statusCode = 503;
  return err;
}

function requireEnabled() {
  if (!available) throw unavailableError();
}

// For tests: pretend the tables exist (or not).
function setAvailableForTests(value) {
  available = !!value;
}

async function exportRows() {
  const pool = db.getPool();
  const result = {};
  for (const key of Object.keys(TABLES)) {
    const spec = TABLES[key];
    const [rows] = await pool.query("SELECT " + spec.columns.join(", ") + " FROM " + spec.table);
    result[key] = rows.map((row) => {
      const out = {};
      spec.columns.forEach((column) => { out[column] = row[column] == null ? null : row[column]; });
      return out;
    });
  }
  return result;
}

async function tableCount(connection, table) {
  const [rows] = await connection.query("SELECT COUNT(*) AS row_count FROM " + table);
  return Number(rows[0].row_count || 0);
}

// Restores every given section in one transaction. The tables are created
// first if needed and must be empty, so a repeated run never duplicates or
// overwrites data.
async function importRows(sections) {
  const keys = Object.keys(TABLES).filter((key) => sections && Array.isArray(sections[key]));
  Object.keys(sections || {}).forEach((key) => {
    if (!TABLES[key]) throw new Error("Unknown table section: " + key);
  });
  for (const key of keys) await db.getPool().query(TABLES[key].sql);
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
      const marks = "(" + spec.columns.map(() => "?").join(", ") + ")";
      for (let offset = 0; offset < rows.length; offset += chunkSize) {
        const chunk = rows.slice(offset, offset + chunkSize);
        const values = [];
        chunk.forEach((row) => {
          spec.columns.forEach((column) => { values.push(row[column] === undefined ? null : row[column]); });
        });
        await connection.query("INSERT INTO " + spec.table + " (" + spec.columns.join(", ") + ") VALUES "
          + chunk.map(() => marks).join(", "), values);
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
  enabled,
  getPool,
  ensureSchema,
  requireEnabled,
  unavailableError,
  setAvailableForTests,
  exportRows,
  importRows
};
