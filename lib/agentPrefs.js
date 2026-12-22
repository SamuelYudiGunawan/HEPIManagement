"use strict";

// An agent's own settings kept on the server, so they are the same on every
// phone. For now only the "Kontak saya di narasi" text: free text with
// {nama} and {hp}, which the menu fills in when it adds the text to a
// narrative. An empty text means the default, "Hubungi {nama}" and {hp}.

const db = require("./db");
const extraDb = require("./extraDb");

const TABLE = extraDb.TABLES.prefs.table;
const MAX_TEMPLATE = 500;
const MAX_LINES = 8;

function httpError(status, message) {
  const err = new Error(message);
  err.statusCode = status;
  return err;
}

function codeOf(agentCode) {
  return String(agentCode || "").toUpperCase().trim();
}

// Plain text only: line breaks are kept, other control characters dropped,
// trailing spaces and runs of blank lines tidied.
function cleanTemplate(value) {
  const text = String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F\u2028\u2029]/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text.length > MAX_TEMPLATE) throw httpError(400, "Teks kontak maksimal " + MAX_TEMPLATE + " huruf.");
  if (text.split("\n").length > MAX_LINES) throw httpError(400, "Teks kontak maksimal " + MAX_LINES + " baris.");
  return text;
}

// "" when not set or when the table cannot be read: the page then uses the
// default text, so /api/me never fails because of this.
async function getContactTemplate(agentCode) {
  if (!extraDb.enabled()) return "";
  try {
    const [rows] = await extraDb.getPool().query(
      "SELECT contact_template FROM " + TABLE + " WHERE agent_code = ?",
      [codeOf(agentCode)]
    );
    return rows.length ? String(rows[0].contact_template || "") : "";
  } catch (e) {
    return "";
  }
}

async function saveContactTemplate(agentCode, body) {
  extraDb.requireEnabled();
  const kode = codeOf(agentCode);
  if (!kode) throw httpError(401, "Login dulu.");
  const template = cleanTemplate(body && body.template);
  await extraDb.getPool().query(
    "INSERT INTO " + TABLE + " (agent_code, contact_template, updated_at) VALUES (?, ?, ?)"
      + " ON DUPLICATE KEY UPDATE contact_template = VALUES(contact_template), updated_at = VALUES(updated_at)",
    [kode, template || null, db.nowDb()]
  );
  return { ok: true, template };
}

module.exports = {
  MAX_TEMPLATE,
  MAX_LINES,
  cleanTemplate,
  getContactTemplate,
  saveContactTemplate
};
