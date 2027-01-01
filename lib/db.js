"use strict";

// Shared MySQL connection pool and small helpers used by every table module
// (activity/attendance and the app-data tables). One pool per process keeps
// the hosting account's connection count low.

const mysql = require("mysql2/promise");

let pool = null;

function mysqlConfig() {
  const required = ["MYSQL_HOST", "MYSQL_USER", "MYSQL_DATABASE"];
  const missing = required.filter((name) => !String(process.env[name] || "").trim());
  if (missing.length) throw new Error("MySQL configuration is missing: " + missing.join(", "));
  if (!process.env.MYSQL_PASSWORD) throw new Error("MYSQL_PASSWORD is not set.");
  const port = Number(process.env.MYSQL_PORT || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("MYSQL_PORT is invalid.");
  const connectionLimit = Math.max(1, Math.min(10, Number(process.env.MYSQL_CONNECTION_LIMIT) || 5));
  const config = {
    host: String(process.env.MYSQL_HOST).trim(),
    port,
    user: String(process.env.MYSQL_USER).trim(),
    password: process.env.MYSQL_PASSWORD,
    database: String(process.env.MYSQL_DATABASE).trim(),
    charset: "utf8mb4",
    waitForConnections: true,
    connectionLimit,
    queueLimit: 20,
    connectTimeout: 5000,
    enableKeepAlive: true,
    multipleStatements: false,
    dateStrings: true
  };
  if (String(process.env.MYSQL_SSL || "").toLowerCase() === "true") {
    config.ssl = { rejectUnauthorized: true };
  }
  return config;
}

function getPool() {
  if (!pool) pool = mysql.createPool(mysqlConfig());
  return pool;
}

async function closePool() {
  if (!pool) return;
  const current = pool;
  pool = null;
  await current.end();
}

async function withTransaction(fn) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    const result = await fn(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// Two requests that insert next to each other can block one another; MySQL
// then undoes one of them, which simply starts over.
async function withRetry(fn, tries) {
  const limit = tries || 5;
  for (let i = 1; ; i++) {
    try {
      return await withTransaction(fn);
    } catch (err) {
      const again = err && (err.code === "ER_LOCK_DEADLOCK" || err.code === "ER_DUP_ENTRY");
      if (!again || i >= limit) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 40 * i));
    }
  }
}

// App tables store absolute timestamps as UTC DATETIME(3). The pool uses
// dateStrings, so values always travel as plain strings and never pass
// through the server's or MySQL's local timezone.
function pad(value, size) {
  return String(value).padStart(size || 2, "0");
}

function toDbDateTime(value) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value || ""));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate())
    + " " + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + ":" + pad(d.getUTCSeconds())
    + "." + pad(d.getUTCMilliseconds(), 3);
}

function fromDbDateTime(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?$/);
  if (!match) return text;
  const fraction = ((match[3] || ".000") + "000").slice(0, 4);
  return match[1] + "T" + match[2] + fraction + "Z";
}

function nowDb() {
  return toDbDateTime(new Date());
}

// Deletes old rows a slice at a time so a large cleanup never holds long
// locks on a table the website is using. The statement must end with
// "LIMIT ?" — the batch size is appended to params.
async function deleteInBatches(sql, params, batchSize, maxBatches) {
  const size = batchSize || 1000;
  const limit = maxBatches || 200;
  let total = 0;
  for (let i = 0; i < limit; i++) {
    const [result] = await getPool().query(sql, (params || []).concat([size]));
    const affected = Number(result.affectedRows || 0);
    total += affected;
    if (affected < size) break;
  }
  return total;
}

async function databaseSize() {
  const [rows] = await getPool().query(
    "SELECT table_name AS name, table_rows AS row_estimate, data_length + index_length AS bytes "
      + "FROM information_schema.TABLES WHERE table_schema = DATABASE() ORDER BY bytes DESC"
  );
  const tables = rows.map((row) => ({
    name: String(row.name || row.NAME || row.TABLE_NAME || ""),
    rows: Number(row.row_estimate || 0),
    bytes: Number(row.bytes || 0)
  }));
  return {
    totalBytes: tables.reduce((sum, table) => sum + table.bytes, 0),
    tables
  };
}

module.exports = {
  getPool,
  closePool,
  withTransaction,
  withRetry,
  toDbDateTime,
  fromDbDateTime,
  nowDb,
  deleteInBatches,
  databaseSize
};
