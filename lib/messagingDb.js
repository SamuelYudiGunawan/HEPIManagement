"use strict";

// MySQL storage for the notification inbox, Web Push subscriptions and the
// daily activity reminder log.

const crypto = require("crypto");
const db = require("./db");
const appDb = require("./appDb");

const NOTIFICATION_TABLE = "hepi_notifications";
const PUSH_TABLE = "hepi_push_subscriptions";
const REMINDER_TABLE = "hepi_activity_reminders";
const AGENT_TABLE = "hepi_agents";

const NOTIFICATION_TITLE_MAX = 200;
const NOTIFICATION_BODY_MAX = 2000;
const NOTIFICATION_URL_MAX = 500;
const PUSH_ENDPOINT_MAX = 2000;

function clip(value, max) {
  const text = String(value == null ? "" : value);
  return text.length > max ? text.slice(0, max) : text;
}

function endpointHash(endpoint) {
  return crypto.createHash("sha256").update(String(endpoint || ""), "utf8").digest("hex");
}

// --- Notifications ----------------------------------------------------------

async function addNotifications(kodes, payload) {
  if (!kodes.length) return;
  const now = db.nowDb();
  const values = [];
  kodes.forEach((kode) => {
    values.push(
      "NTF-" + Date.now() + "-" + crypto.randomBytes(4).toString("hex"),
      kode,
      clip(payload.title || "HEPI Property", NOTIFICATION_TITLE_MAX),
      clip(payload.body || "", NOTIFICATION_BODY_MAX),
      clip(payload.url || "/", NOTIFICATION_URL_MAX),
      now
    );
  });
  await appDb.getPool().query(
    "INSERT INTO " + NOTIFICATION_TABLE + " (notification_id, agent_code, title, body, url, created_at) VALUES "
      + kodes.map(() => "(?, ?, ?, ?, ?, ?)").join(", "),
    values
  );
}

async function listNotifications(kode, maxAgeMs) {
  const now = Date.now();
  const [rows] = await appDb.getPool().query(
    "SELECT notification_id, agent_code, title, body, url, created_at FROM " + NOTIFICATION_TABLE
      + " WHERE agent_code = ? AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC, id DESC LIMIT 200",
    [kode, db.toDbDateTime(new Date(now - maxAgeMs)), db.toDbDateTime(new Date(now + 60000))]
  );
  return rows.map((row) => ({
    id: String(row.notification_id || ""),
    kodeAgen: String(row.agent_code || ""),
    title: String(row.title || "HEPI Property"),
    body: String(row.body || ""),
    url: String(row.url || "/"),
    dateCreated: db.fromDbDateTime(row.created_at)
  }));
}

async function clearNotifications(kode, notificationId) {
  const params = [kode];
  let sql = "DELETE FROM " + NOTIFICATION_TABLE + " WHERE agent_code = ?";
  if (notificationId) {
    sql += " AND notification_id = ?";
    params.push(String(notificationId));
  }
  const [result] = await appDb.getPool().query(sql, params);
  return Number(result.affectedRows || 0);
}

async function deleteNotificationsBefore(cutoff) {
  return db.deleteInBatches(
    "DELETE FROM " + NOTIFICATION_TABLE + " WHERE created_at < ? ORDER BY created_at LIMIT ?",
    [db.toDbDateTime(cutoff)]
  );
}

// --- Push subscriptions -----------------------------------------------------

async function saveSubscription(kode, subscription, userAgent) {
  const endpoint = String(subscription.endpoint || "");
  if (endpoint.length > PUSH_ENDPOINT_MAX) {
    const err = new Error("Data subscription tidak valid.");
    err.statusCode = 400;
    throw err;
  }
  const keys = subscription.keys || {};
  await appDb.getPool().query(
    "INSERT INTO " + PUSH_TABLE + " (endpoint_hash, agent_code, endpoint, p256dh, auth, user_agent, created_at) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE agent_code = VALUES(agent_code), "
      + "endpoint = VALUES(endpoint), p256dh = VALUES(p256dh), auth = VALUES(auth), "
      + "user_agent = VALUES(user_agent), created_at = VALUES(created_at)",
    [
      endpointHash(endpoint), kode, endpoint, clip(keys.p256dh, 255), clip(keys.auth, 255),
      clip(userAgent, 512), db.nowDb()
    ]
  );
}

// Returned in the same [kode, endpoint, p256dh, auth] shape as Sheets rows.
async function subscriptionsFor(kodes) {
  if (!kodes.length) return [];
  const [rows] = await appDb.getPool().query(
    "SELECT agent_code, endpoint, p256dh, auth FROM " + PUSH_TABLE + " WHERE agent_code IN ("
      + kodes.map(() => "?").join(", ") + ")",
    kodes
  );
  return rows.map((row) => [String(row.agent_code), String(row.endpoint), String(row.p256dh), String(row.auth)]);
}

async function removeSubscription(endpoint) {
  await appDb.getPool().query("DELETE FROM " + PUSH_TABLE + " WHERE endpoint_hash = ?", [endpointHash(endpoint)]);
}

async function deleteSubscriptionsOfInactiveAgents() {
  const [result] = await appDb.getPool().query(
    "DELETE p FROM " + PUSH_TABLE + " p LEFT JOIN " + AGENT_TABLE + " a ON a.agent_code = p.agent_code "
      + "WHERE a.agent_code IS NULL OR a.active = 0"
  );
  return Number(result.affectedRows || 0);
}

// --- Activity reminders -----------------------------------------------------

// Returns the codes that had not been reminded for dateKey yet and records
// them as reminded. Each code is claimed with its own INSERT IGNORE, so when
// two app processes run the reminder cron at once, every agent is claimed
// (and reminded) by only one of them.
async function claimReminders(dateKey, kodes) {
  if (!kodes.length) return [];
  const pool = appDb.getPool();
  const [rows] = await pool.query(
    "SELECT agent_code FROM " + REMINDER_TABLE + " WHERE reminder_date = ? AND agent_code IN ("
      + kodes.map(() => "?").join(", ") + ")",
    [dateKey].concat(kodes)
  );
  const already = new Set(rows.map((row) => String(row.agent_code)));
  const pending = kodes.filter((kode) => !already.has(kode));
  if (!pending.length) return [];
  const now = db.nowDb();
  const claimed = [];
  for (const kode of pending) {
    const [result] = await pool.query(
      "INSERT IGNORE INTO " + REMINDER_TABLE + " (reminder_date, agent_code, sent_at) VALUES (?, ?, ?)",
      [dateKey, kode, now]
    );
    if (result.affectedRows === 1) claimed.push(kode);
  }
  return claimed;
}

async function deleteRemindersBefore(dateKey) {
  return db.deleteInBatches(
    "DELETE FROM " + REMINDER_TABLE + " WHERE reminder_date < ? ORDER BY reminder_date LIMIT ?",
    [dateKey]
  );
}

module.exports = {
  endpointHash,
  addNotifications,
  listNotifications,
  clearNotifications,
  deleteNotificationsBefore,
  saveSubscription,
  subscriptionsFor,
  removeSubscription,
  deleteSubscriptionsOfInactiveAgents,
  claimReminders,
  deleteRemindersBefore
};
