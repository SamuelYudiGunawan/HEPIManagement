"use strict";

const dates = require("./dates");
const activity = require("./activity");
const agents = require("./agents");
const adminLog = require("./adminLog");
const push = require("./push");

async function handleCron(now) {
  const current = now instanceof Date ? now : new Date();
  const parts = dates.partsInTz(current);
  if (parts.hour !== 22) {
    return { ok: true, skipped: true, reason: "outside_reminder_time" };
  }

  const dateKey = dates.ymd(current);
  // Adminkantor who use Log Harian get its own reminder at 16:45 instead.
  const agentMap = await agents.getAgentDataFromSheet();
  const missing = (await activity.listAgentsMissingActivity(dateKey))
    .filter((kode) => !adminLog.usesLog(agentMap[kode]));
  if (!missing.length) {
    return { ok: true, skipped: true, reason: "all_activities_filled", date: dateKey };
  }

  const result = await push.notifyDailyActivityReminder(missing, dateKey);
  return {
    ok: true,
    date: dateKey,
    missing: missing.length,
    notified: result.sent,
    alreadyNotified: result.skipped
  };
}

module.exports = { handleCron };
