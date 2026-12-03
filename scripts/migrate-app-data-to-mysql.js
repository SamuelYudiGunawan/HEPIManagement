"use strict";

// Copies Data Agen, Form Listing Queue, Revisi Listing, Push Subscriptions,
// recent Notifications and recent Activity Reminders from Google Sheets
// into MySQL. Without --import it only validates and prints a summary.
// Google Sheets is never modified.

try { require("dotenv").config(); } catch (e) {}

process.env.APP_DATA_STORAGE = "mysql";

const sheets = require("../lib/sheets");
const appDb = require("../lib/appDb");
const db = require("../lib/db");
const dates = require("../lib/dates");
const messagingDb = require("../lib/messagingDb");
const { normalizePhone_ } = require("../lib/parser");
const {
  SHEET_NAMES,
  NOTIFICATION_RETENTION_DAYS,
  ACTIVITY_REMINDER_RETENTION_DAYS
} = require("../lib/config");

const doImport = process.argv.includes("--import");
const showHelp = process.argv.includes("--help");
const DAY_MS = 24 * 60 * 60 * 1000;

function blankRow(row) {
  return !row || !row.some((value) => String(value == null ? "" : value).trim());
}

function cell(row, index) {
  const value = row[index];
  return value == null ? "" : String(value);
}

async function readTab(title, range, sheetTitles) {
  if (!sheetTitles.has(title)) return { exists: false, rows: [] };
  const values = await sheets.getValues(title, range);
  return { exists: true, rows: values.slice(1) };
}

function createIssues() {
  const errors = [];
  const warnings = [];
  return {
    errors,
    warnings,
    error(tab, rowNumber, message) { errors.push(tab + " row " + rowNumber + ": " + message); },
    warn(tab, rowNumber, message) {
      warnings.push(tab + (rowNumber ? " row " + rowNumber : "") + ": " + message);
    }
  };
}

function limited(value, max, tab, rowNumber, label, issues) {
  const text = String(value == null ? "" : value).trim();
  if (text.length > max) issues.error(tab, rowNumber, label + " is longer than " + max + " characters.");
  return text;
}

function timestamp(value, tab, rowNumber, label, issues, fallbackMs) {
  const ms = dates.dateCreatedMs(value);
  if (ms) return db.toDbDateTime(new Date(ms));
  if (fallbackMs) {
    if (String(value || "").trim()) issues.warn(tab, rowNumber, label + " is not a valid date; using fallback.");
    return db.toDbDateTime(new Date(fallbackMs));
  }
  issues.error(tab, rowNumber, label + " is missing or invalid.");
  return null;
}

function isActive(value) {
  const active = String(value || "ya").trim().toLowerCase();
  return !(active === "tidak" || active === "no" || active === "n" || active === "nonaktif");
}

function readAgents(rows, issues, nowDb) {
  const tab = SHEET_NAMES.AGENTS;
  const byCode = new Map();
  rows.forEach((row, index) => {
    if (blankRow(row)) return;
    const rowNumber = index + 2;
    const kode = limited(cell(row, 0).toUpperCase(), 32, tab, rowNumber, "kode_agen", issues);
    if (!kode) {
      issues.warn(tab, rowNumber, "skipped: kode_agen is blank.");
      return;
    }
    const emails = Array.from(new Set(cell(row, 6).toLowerCase().split(/[,;\n]+/).map((e) => e.trim()).filter(Boolean)));
    const record = {
      agent_code: kode,
      agent_name: limited(cell(row, 1), 160, tab, rowNumber, "nama_agen", issues),
      status: limited(cell(row, 3).toLowerCase(), 32, tab, rowNumber, "status", issues),
      phone: limited(normalizePhone_(row[4]), 32, tab, rowNumber, "hp", issues),
      active: isActive(row[5]) ? 1 : 0,
      emails: limited(emails.join(","), 1000, tab, rowNumber, "email", issues),
      created_at: nowDb,
      updated_at: nowDb
    };
    if (byCode.has(kode)) {
      issues.warn(tab, rowNumber, "duplicate kode " + kode + "; the later row is kept (same as the website).");
    }
    byCode.set(kode, record);
  });

  const emailOwner = new Map();
  byCode.forEach((agent) => {
    agent.emails.split(",").filter(Boolean).forEach((email) => {
      if (emailOwner.has(email)) {
        issues.warn(tab, 0, "email " + email + " is used by both " + emailOwner.get(email) + " and " + agent.agent_code
          + "; login picks the active agent. Remove it from one of them in Kelola Agen.");
      } else {
        emailOwner.set(email, agent.agent_code);
      }
    });
  });
  return Array.from(byCode.values());
}

function readFormListings(rows, issues) {
  const tab = SHEET_NAMES.FORM_LISTING_QUEUE;
  const seen = new Set();
  const out = [];
  rows.forEach((row, index) => {
    if (blankRow(row)) return;
    const rowNumber = index + 2;
    const fileId = limited(cell(row, 0), 128, tab, rowNumber, "file_id", issues);
    if (!fileId) {
      issues.error(tab, rowNumber, "file_id is blank.");
      return;
    }
    if (seen.has(fileId)) {
      issues.warn(tab, rowNumber, "duplicate file_id " + fileId + "; only the first row is kept (same as the website).");
      return;
    }
    seen.add(fileId);
    const createdAt = timestamp(row[11], tab, rowNumber, "date_created", issues,
      dates.dateCreatedMs(row[1]) || 0);
    const createdMs = createdAt ? Date.parse(db.fromDbDateTime(createdAt)) : 0;
    let tanggal = dates.toDateKey(row[1]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) {
      if (createdMs) {
        if (cell(row, 1).trim()) issues.warn(tab, rowNumber, "tanggal is not a valid date; using date_created.");
        tanggal = dates.ymd(new Date(createdMs));
      } else {
        issues.error(tab, rowNumber, "tanggal is invalid.");
      }
    }
    out.push({
      file_id: fileId,
      tanggal,
      agent_code: limited(cell(row, 2).toUpperCase(), 32, tab, rowNumber, "kode_agen", issues),
      agent_name: limited(cell(row, 3), 160, tab, rowNumber, "nama_agen", issues),
      form_file_id: limited(cell(row, 4), 128, tab, rowNumber, "form_file_id", issues),
      form_file_name: limited(cell(row, 5), 255, tab, rowNumber, "form_file_name", issues),
      form_mime: limited(cell(row, 6), 100, tab, rowNumber, "form_mime", issues),
      property_file_id: limited(cell(row, 7), 128, tab, rowNumber, "property_file_id", issues),
      narasi: cell(row, 8),
      status: limited(cell(row, 9) || "pending", 16, tab, rowNumber, "status", issues),
      feedback: cell(row, 10),
      created_at: createdAt,
      updated_at: timestamp(row[12], tab, rowNumber, "date_updated", issues, createdMs),
      folder_link: limited(cell(row, 13), 512, tab, rowNumber, "folder_link", issues),
      judul: limited(cell(row, 14), 255, tab, rowNumber, "judul", issues)
    });
  });
  return out;
}

function readRevisions(rows, issues) {
  const tab = SHEET_NAMES.REVISIONS;
  const seen = new Set();
  const out = [];
  rows.forEach((row, index) => {
    if (blankRow(row)) return;
    const rowNumber = index + 2;
    const revisionId = limited(cell(row, 0), 64, tab, rowNumber, "revision_id", issues);
    if (!revisionId) {
      issues.error(tab, rowNumber, "revision_id is blank.");
      return;
    }
    if (seen.has(revisionId)) {
      issues.warn(tab, rowNumber, "duplicate revision_id " + revisionId + "; only the first row is kept (same as the website).");
      return;
    }
    seen.add(revisionId);
    let perubahan = cell(row, 5) || "[]";
    try {
      if (!Array.isArray(JSON.parse(perubahan))) throw new Error("not a list");
    } catch (e) {
      issues.warn(tab, rowNumber, "perubahan is not a valid list; stored as empty (the website already shows it as empty).");
      perubahan = "[]";
    }
    const createdAt = timestamp(row[10], tab, rowNumber, "date_created", issues);
    const createdMs = createdAt ? Date.parse(db.fromDbDateTime(createdAt)) : 0;
    out.push({
      revision_id: revisionId,
      file_id: limited(cell(row, 1), 128, tab, rowNumber, "file_id", issues),
      nama_listing: limited(cell(row, 2), 512, tab, rowNumber, "nama_listing", issues),
      agent_code: limited(cell(row, 3).toUpperCase(), 32, tab, rowNumber, "kode_agen", issues),
      agent_name: limited(cell(row, 4), 160, tab, rowNumber, "nama_agen", issues),
      perubahan,
      foto_baru_id: limited(cell(row, 6), 128, tab, rowNumber, "foto_baru_id", issues),
      catatan: cell(row, 7),
      status: limited(cell(row, 8) || "pending", 16, tab, rowNumber, "status", issues),
      feedback: cell(row, 9),
      created_at: createdAt,
      updated_at: timestamp(row[11], tab, rowNumber, "date_updated", issues, createdMs),
      narasi: cell(row, 12)
    });
  });
  return out;
}

function readPushSubscriptions(rows, issues, nowMs) {
  const tab = SHEET_NAMES.PUSH_SUBSCRIPTIONS;
  const byHash = new Map();
  rows.forEach((row, index) => {
    if (blankRow(row)) return;
    const rowNumber = index + 2;
    const endpoint = cell(row, 1).trim();
    const kode = cell(row, 0).toUpperCase().trim();
    if (!endpoint || !kode) {
      issues.warn(tab, rowNumber, "skipped: kode_agen or endpoint is blank.");
      return;
    }
    if (endpoint.length > 2000) {
      issues.warn(tab, rowNumber, "skipped: endpoint is longer than 2000 characters.");
      return;
    }
    const hash = messagingDb.endpointHash(endpoint);
    if (byHash.has(hash)) issues.warn(tab, rowNumber, "duplicate endpoint; the later row is kept.");
    byHash.set(hash, {
      endpoint_hash: hash,
      agent_code: limited(kode, 32, tab, rowNumber, "kode_agen", issues),
      endpoint,
      p256dh: limited(cell(row, 2), 255, tab, rowNumber, "p256dh", issues),
      auth: limited(cell(row, 3), 255, tab, rowNumber, "auth", issues),
      user_agent: cell(row, 4).slice(0, 512),
      created_at: timestamp(row[5], tab, rowNumber, "date_created", issues, nowMs)
    });
  });
  return Array.from(byHash.values());
}

function readNotifications(rows, issues, nowMs) {
  const tab = SHEET_NAMES.NOTIFICATIONS;
  const cutoff = nowMs - NOTIFICATION_RETENTION_DAYS * DAY_MS;
  const seen = new Set();
  const out = [];
  let older = 0;
  rows.forEach((row, index) => {
    if (blankRow(row)) return;
    const rowNumber = index + 2;
    const createdMs = dates.dateCreatedMs(row[5]);
    if (!createdMs || createdMs < cutoff) {
      older++;
      return;
    }
    let id = cell(row, 0).trim().slice(0, 48);
    if (!id || seen.has(id)) id = "NTF-MIG-" + rowNumber;
    seen.add(id);
    const kode = cell(row, 1).toUpperCase().trim();
    if (!kode) return;
    out.push({
      notification_id: id,
      agent_code: kode.slice(0, 32),
      title: cell(row, 2).slice(0, 200) || "HEPI Property",
      body: cell(row, 3).slice(0, 2000),
      url: cell(row, 4).slice(0, 500) || "/",
      created_at: db.toDbDateTime(new Date(createdMs))
    });
  });
  return { rows: out, older };
}

function readReminders(rows, issues, nowMs) {
  const tab = SHEET_NAMES.ACTIVITY_REMINDERS;
  const cutoffKey = dates.ymd(new Date(nowMs - ACTIVITY_REMINDER_RETENTION_DAYS * DAY_MS));
  const byKey = new Map();
  let older = 0;
  rows.forEach((row, index) => {
    if (blankRow(row)) return;
    const rowNumber = index + 2;
    const dateKey = dates.toDateKey(row[1]);
    const kode = cell(row, 2).toUpperCase().trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !kode) {
      older++;
      return;
    }
    if (dateKey < cutoffKey) {
      older++;
      return;
    }
    byKey.set(dateKey + "|" + kode, {
      reminder_date: dateKey,
      agent_code: kode.slice(0, 32),
      sent_at: timestamp(row[3], tab, rowNumber, "date_sent", issues, nowMs)
    });
  });
  return { rows: Array.from(byKey.values()), older };
}

async function readSource() {
  const meta = await sheets.getSheetMeta(true);
  const titles = new Set(meta.map((p) => p.title));
  const [agentTab, formTab, revisionTab, pushTab, notificationTab, reminderTab] = await Promise.all([
    readTab(SHEET_NAMES.AGENTS, "A1:G", titles),
    readTab(SHEET_NAMES.FORM_LISTING_QUEUE, "A1:O", titles),
    readTab(SHEET_NAMES.REVISIONS, "A1:M", titles),
    readTab(SHEET_NAMES.PUSH_SUBSCRIPTIONS, "A1:F", titles),
    readTab(SHEET_NAMES.NOTIFICATIONS, "A1:F", titles),
    readTab(SHEET_NAMES.ACTIVITY_REMINDERS, "A1:D", titles)
  ]);
  if (!agentTab.exists) throw new Error("Sheet " + SHEET_NAMES.AGENTS + " was not found.");

  const issues = createIssues();
  const nowMs = Date.now();
  const nowDb = db.toDbDateTime(new Date(nowMs));
  const notifications = readNotifications(notificationTab.rows, issues, nowMs);
  const reminders = readReminders(reminderTab.rows, issues, nowMs);
  return {
    sections: {
      agents: readAgents(agentTab.rows, issues, nowDb),
      formListings: readFormListings(formTab.rows, issues),
      revisions: readRevisions(revisionTab.rows, issues),
      pushSubscriptions: readPushSubscriptions(pushTab.rows, issues, nowMs),
      notifications: notifications.rows,
      activityReminders: reminders.rows
    },
    skipped: { notifications: notifications.older, activityReminders: reminders.older },
    issues
  };
}

async function main() {
  if (showHelp) {
    console.log("Usage: node scripts/migrate-app-data-to-mysql.js [--import]");
    console.log("Without --import, validates the Google Sheets source and prints a dry-run summary.");
    return;
  }
  if (!process.env.GOOGLE_SHEETS_ID) throw new Error("GOOGLE_SHEETS_ID is not set.");
  if (!process.env.MYSQL_HOST || !process.env.MYSQL_USER || !process.env.MYSQL_DATABASE || !process.env.MYSQL_PASSWORD) {
    throw new Error("Set MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, and MYSQL_DATABASE before running migration.");
  }

  const source = await readSource();
  const s = source.sections;
  console.log("Data Agen: " + s.agents.length + " agent(s) (" + s.agents.filter((a) => a.active).length + " active)");
  console.log("Form Listing Queue: " + s.formListings.length + " row(s)");
  console.log("Revisi Listing: " + s.revisions.length + " row(s)");
  console.log("Push Subscriptions: " + s.pushSubscriptions.length + " row(s)");
  console.log("Notifications (last " + NOTIFICATION_RETENTION_DAYS + " days): " + s.notifications.length
    + " row(s); older rows left out: " + source.skipped.notifications);
  console.log("Activity Reminders (last " + ACTIVITY_REMINDER_RETENTION_DAYS + " days): " + s.activityReminders.length
    + " row(s); older rows left out: " + source.skipped.activityReminders);

  if (source.issues.warnings.length) {
    console.log("Warnings (" + source.issues.warnings.length + "):");
    source.issues.warnings.slice(0, 60).forEach((w) => console.log("- " + w));
    if (source.issues.warnings.length > 60) console.log("- Additional warnings omitted.");
  }
  if (source.issues.errors.length) {
    console.error("Source validation found " + source.issues.errors.length + " issue(s) that block the import:");
    source.issues.errors.slice(0, 60).forEach((e) => console.error("- " + e));
    if (source.issues.errors.length > 60) console.error("- Additional issues omitted.");
    process.exitCode = 1;
    return;
  }

  await appDb.checkSchema();
  if (!doImport) {
    console.log("MySQL tables found. Dry run only; no database rows were written. Use --import after reviewing this report.");
    return;
  }

  const counts = await appDb.importRows(s);
  console.log("Imported rows: " + Object.keys(counts).map((key) => key + "=" + counts[key]).join(", "));
  console.log("Google Sheets was left unchanged.");
}

main().catch((error) => {
  console.error(error && error.message ? error.message : "Migration failed.");
  process.exitCode = 1;
}).finally(() => db.closePool().catch(() => {}));
