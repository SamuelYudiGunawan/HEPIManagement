"use strict";

// Daily MySQL housekeeping, triggered by the existing 10-minute cron:
// - delete notifications older than NOTIFICATION_RETENTION_DAYS
// - delete activity reminders older than ACTIVITY_REMINDER_RETENTION_DAYS
// - delete push subscriptions of inactive or removed agents
// - warn the agent managers when the database passes DB_SIZE_ALERT_MB
// Hosting plans usually do not allow MySQL's own event scheduler, so the
// app runs this itself once a day during the 03:00 WIB hour.

const appDb = require("./appDb");
const activityDb = require("./activityDb");
const db = require("./db");
const dates = require("./dates");
const messagingDb = require("./messagingDb");
const push = require("./push");
const {
  NOTIFICATION_RETENTION_DAYS,
  ACTIVITY_REMINDER_RETENTION_DAYS,
  DB_SIZE_ALERT_MB,
  AGENT_MANAGER_CODES
} = require("./config");

const RUN_HOUR = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
let lastRunDate = "";
let running = null;

function formatMb(bytes) {
  return (bytes / (1024 * 1024)).toLocaleString("id-ID", { maximumFractionDigits: 1 }) + " MB";
}

async function runCleanup(now) {
  const current = now instanceof Date ? now : new Date();
  const result = { ok: true };

  if (appDb.enabled()) {
    result.notificationsDeleted = await messagingDb.deleteNotificationsBefore(
      new Date(current.getTime() - NOTIFICATION_RETENTION_DAYS * DAY_MS)
    );
    result.remindersDeleted = await messagingDb.deleteRemindersBefore(
      dates.ymd(new Date(current.getTime() - ACTIVITY_REMINDER_RETENTION_DAYS * DAY_MS))
    );
    result.pushSubscriptionsDeleted = await messagingDb.deleteSubscriptionsOfInactiveAgents();
  }

  if (appDb.enabled() || activityDb.enabled()) {
    const size = await db.databaseSize();
    result.databaseBytes = size.totalBytes;
    const alertBytes = DB_SIZE_ALERT_MB * 1024 * 1024;
    if (size.totalBytes >= alertBytes) {
      result.sizeAlert = true;
      const body = "Database sudah " + formatMb(size.totalBytes) + " (batas peringatan " + formatMb(alertBytes)
        + "). Cek halaman Kelola Agen.";
      await Promise.all(AGENT_MANAGER_CODES.map((kode) => push.notifyAgent(kode, {
        title: "Database Hampir Penuh",
        body,
        url: "/kelola-agen"
      })));
    }
  }
  return result;
}

async function handleCron(now, log) {
  const current = now instanceof Date ? now : new Date();
  if (!appDb.enabled() && !activityDb.enabled()) return { skipped: true, reason: "mysql_not_enabled" };
  const parts = dates.partsInTz(current);
  const today = dates.ymd(current);
  if (parts.hour !== RUN_HOUR) return { skipped: true, reason: "outside_cleanup_time" };
  if (lastRunDate === today) return { skipped: true, reason: "already_ran_today" };
  if (running) return { skipped: true, reason: "already_running" };

  running = runCleanup(current).then((result) => {
    lastRunDate = today;
    return result;
  }, (error) => {
    if (log) log.error({ err: error && error.message }, "Database cleanup failed");
    return { ok: false, error: "Database cleanup failed" };
  }).finally(() => {
    running = null;
  });
  return running;
}

module.exports = { handleCron, runCleanup };
