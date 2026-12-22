"use strict";

// Jadwal Survey in each agent's own Google Calendar
// (FEATURE_SURVEY_CALENDAR).
//
// An agent connects once from the Jadwal page. Google asks them to let the
// app "make secondary calendars and manage the events on them"
// (calendar.app.created): the app makes a "HEPI Survey" calendar in their
// account and can see or change nothing else. Every survey is then created,
// moved or removed there, with a pop-up 1 hour before.
//
// The sign-in token is kept encrypted (key derived from SESSION_SECRET) and
// is not in backups. A change that cannot reach Google is marked "pending"
// and retried by the 10-minute cron.

const crypto = require("crypto");
const { google } = require("googleapis");
const access = require("./access");
const agents = require("./agents");
const dates = require("./dates");
const db = require("./db");
const extraDb = require("./extraDb");
const listings = require("./listings");
const { FEATURES } = require("./config");

const SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
const LINKS = extraDb.TABLES.calendarLinks.table;
const SURVEYS = extraDb.TABLES.surveys.table;
const LEADS = extraDb.TABLES.leads.table;
const CALENDAR_NAME = "HEPI Survey";
const TZ = "Asia/Jakarta";
const REQUEST_TIMEOUT_MS = 10000;
const RETRY_BATCH = 20;

function httpError(status, message, code) {
  const err = new Error(message);
  err.statusCode = status;
  if (code) err.code = code;
  return err;
}

function codeOf(value) {
  return String((value && value.kode) || value || "").toUpperCase().trim();
}

function redirectUri() {
  const explicit = String(process.env.CALENDAR_REDIRECT_URI || "").trim();
  if (explicit) return explicit;
  const origin = String(process.env.PUBLIC_ORIGIN || "").trim().replace(/\/+$/, "");
  return origin ? origin + "/auth/google/calendar/callback" : "";
}

// Uses the same OAuth client as Sign-in with Google.
function configured() {
  return !!(process.env.SSO_GOOGLE_CLIENT_ID && process.env.SSO_GOOGLE_CLIENT_SECRET && redirectUri());
}

function switchedOn() {
  return FEATURES.surveyCalendar === "on" || FEATURES.surveyCalendar === "preview";
}

function canUse(agent) {
  return configured() && extraDb.enabled() && agents.featureVisible("surveyCalendar", agent)
    && access.featuresFor(agent).survey === true;
}

// ---- token encryption ----

function tokenKey() {
  const secret = String(process.env.SESSION_SECRET || "");
  if (!secret) throw new Error("SESSION_SECRET is not set.");
  return Buffer.from(crypto.hkdfSync("sha256", secret, "hepi-calendar", "refresh-token", 32));
}

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", tokenKey(), iv);
  const body = Buffer.concat([cipher.update(String(token), "utf8"), cipher.final()]);
  return "v1:" + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

// "" when it cannot be read (SESSION_SECRET changed): the agent connects
// again.
function decryptToken(stored) {
  const value = String(stored || "");
  if (!value.startsWith("v1:")) return "";
  try {
    const raw = Buffer.from(value.slice(3), "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", tokenKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch (e) {
    return "";
  }
}

// ---- Google calls (replaced in tests) ----

function oauthClient() {
  return new google.auth.OAuth2(process.env.SSO_GOOGLE_CLIENT_ID, process.env.SSO_GOOGLE_CLIENT_SECRET, redirectUri());
}

// One client per token, so access tokens are reused until they expire.
const apiCache = new Map();
function calendarApi(refreshToken) {
  let api = apiCache.get(refreshToken);
  if (!api) {
    if (apiCache.size > 200) apiCache.clear();
    const auth = oauthClient();
    auth.setCredentials({ refresh_token: refreshToken });
    api = google.calendar({ version: "v3", auth, timeout: REQUEST_TIMEOUT_MS });
    apiCache.set(refreshToken, api);
  }
  return api;
}

const gapi = {
  authUrl(state, loginHint) {
    return oauthClient().generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: true,
      scope: ["openid", "email", SCOPE],
      state,
      login_hint: loginHint || undefined
    });
  },
  async exchange(code) {
    const client = oauthClient();
    const { tokens } = await client.getToken(code);
    let email = "";
    if (tokens.id_token) {
      try {
        const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: process.env.SSO_GOOGLE_CLIENT_ID });
        email = String((ticket.getPayload() || {}).email || "");
      } catch (e) {}
    }
    return { refreshToken: tokens.refresh_token || "", scope: String(tokens.scope || ""), email };
  },
  async revoke(refreshToken) {
    await oauthClient().revokeToken(refreshToken);
  },
  async createCalendar(refreshToken) {
    const res = await calendarApi(refreshToken).calendars.insert({
      requestBody: { summary: CALENDAR_NAME, timeZone: TZ, description: "Jadwal survey dari HEPI Management." }
    });
    return res.data.id;
  },
  async calendarExists(refreshToken, calendarId) {
    try {
      await calendarApi(refreshToken).calendars.get({ calendarId });
      return true;
    } catch (err) {
      if (errorKind(err) === "gone") return false;
      throw err;
    }
  },
  async insertEvent(refreshToken, calendarId, body) {
    const res = await calendarApi(refreshToken).events.insert({ calendarId, requestBody: body });
    return res.data.id;
  },
  async updateEvent(refreshToken, calendarId, eventId, body) {
    await calendarApi(refreshToken).events.update({ calendarId, eventId, requestBody: body });
  },
  async deleteEvent(refreshToken, calendarId, eventId) {
    try {
      await calendarApi(refreshToken).events.delete({ calendarId, eventId });
    } catch (err) {
      if (errorKind(err) !== "gone") throw err;
    }
  }
};

// auth: the agent took the permission back (or it expired): connect again.
// gone: the event or the calendar was deleted in Google Calendar.
// retry: Google or the network is busy. fail: anything else.
function errorKind(err) {
  const response = err && err.response;
  const data = (response && response.data) || {};
  const status = Number((response && response.status) || (err && (err.status || err.code)) || 0);
  const reason = String((data.error && data.error.errors && data.error.errors[0] && data.error.errors[0].reason)
    || (err && err.errors && err.errors[0] && err.errors[0].reason) || "");
  const text = String((err && err.message) || "") + " " + (typeof data.error === "string" ? data.error : "");
  if (/invalid_grant|unauthorized_client|invalid_client/i.test(text)) return "auth";
  if (status === 404 || status === 410) return "gone";
  if (status === 429 || /rateLimitExceeded|userRateLimitExceeded|backendError/.test(reason)) return "retry";
  if (status === 401 || status === 403) return "auth";
  if (!status || status >= 500) return "retry";
  return "fail";
}

function shortError(err) {
  return String((err && err.message) || err || "error").replace(/\s+/g, " ").slice(0, 250);
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

// ---- connection ----

async function getLink(agentCode) {
  const [rows] = await extraDb.getPool().query(
    "SELECT agent_code, google_email, refresh_token, calendar_id, status, last_error FROM " + LINKS + " WHERE agent_code = ?",
    [codeOf(agentCode)]
  );
  if (!rows.length) return null;
  const row = rows[0];
  const token = decryptToken(row.refresh_token);
  return {
    kode: String(row.agent_code),
    email: String(row.google_email || ""),
    token,
    calendarId: String(row.calendar_id || ""),
    status: row.status === "ok" && !token ? "putus" : String(row.status || "off"),
    lastError: String(row.last_error || "")
  };
}

async function isConnected(agentCode) {
  if (!switchedOn() || !configured() || !extraDb.enabled()) return false;
  const link = await getLink(agentCode);
  return !!(link && link.status === "ok" && link.calendarId);
}

// What the Jadwal page shows about the calendar.
async function statusFor(agent) {
  if (!canUse(agent)) return { available: false };
  const link = await getLink(codeOf(agent));
  return {
    available: true,
    connected: !!(link && link.status === "ok" && link.calendarId),
    broken: !!(link && link.status === "putus"),
    email: link ? link.email : "",
    calendarName: CALENDAR_NAME
  };
}

// loginHint: the Google account the agent signed in with, picked first.
function connectUrl(agent, state, loginHint) {
  if (!canUse(agent)) throw httpError(403, "Google Calendar belum tersedia untuk akun kamu.");
  return gapi.authUrl(state, loginHint || (agent.emails && agent.emails[0]) || "");
}

async function markLinkBroken(kode, err) {
  await extraDb.getPool().query(
    "UPDATE " + LINKS + " SET status = 'putus', last_error = ?, updated_at = ? WHERE agent_code = ?",
    [shortError(err), db.nowDb(), kode]
  );
}

// After Google sends the agent back with a code.
async function handleCallback(agentCode, code) {
  const agent = await agents.requireAgent(agentCode);
  if (!canUse(agent)) throw httpError(403, "Google Calendar belum tersedia untuk akun kamu.");
  const kode = codeOf(agent);
  let got;
  try {
    got = await gapi.exchange(code);
  } catch (err) {
    throw httpError(400, "Google menolak sambungan. Coba lagi.", "oauth");
  }
  if (got.scope.split(/\s+/).indexOf(SCOPE) < 0) {
    throw httpError(400, "Izin kalender belum dicentang. Sambungkan lagi dan centang izin Google Calendar.", "noscope");
  }
  if (!got.refreshToken) throw httpError(400, "Google tidak memberi izin yang dibutuhkan. Coba lagi.", "notoken");

  const old = await getLink(kode);
  let calendarId = "";
  if (old && old.calendarId) {
    try {
      if (await gapi.calendarExists(got.refreshToken, old.calendarId)) calendarId = old.calendarId;
    } catch (e) {}
  }
  if (!calendarId) calendarId = await gapi.createCalendar(got.refreshToken);

  const now = db.nowDb();
  const pool = extraDb.getPool();
  await pool.query(
    "INSERT INTO " + LINKS + " (agent_code, google_email, refresh_token, calendar_id, status, last_error, connected_at, updated_at)"
      + " VALUES (?, ?, ?, ?, 'ok', '', ?, ?) ON DUPLICATE KEY UPDATE google_email = VALUES(google_email),"
      + " refresh_token = VALUES(refresh_token), calendar_id = VALUES(calendar_id), status = 'ok', last_error = '',"
      + " connected_at = VALUES(connected_at), updated_at = VALUES(updated_at)",
    [kode, got.email.slice(0, 255), encryptToken(got.refreshToken), calendarId, now, now]
  );
  // Events made in another (deleted) calendar cannot be reached any more.
  if (!old || old.calendarId !== calendarId) {
    await pool.query("UPDATE " + SURVEYS + " SET gcal_event_id = NULL WHERE agent_code = ?", [kode]);
  }
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
  await pool.query(
    "UPDATE " + SURVEYS + " SET gcal_state = 'pending', gcal_error = '' WHERE agent_code = ? AND survey_date >= ?"
      + " AND (status <> 'batal' OR gcal_event_id IS NOT NULL)",
    [kode, dates.ymd(yesterday)]
  );
  const synced = await syncPending({ kode, limit: 40, minAgeMs: 0 });
  return { ok: true, email: got.email, synced };
}

// The calendar and its events stay in the agent's Google Calendar; only the
// app's access is taken back.
async function disconnect(agentCode) {
  extraDb.requireEnabled();
  const kode = codeOf(agentCode);
  const link = await getLink(kode);
  if (link && link.token) {
    apiCache.delete(link.token);
    try { await withTimeout(gapi.revoke(link.token), REQUEST_TIMEOUT_MS); } catch (e) {}
  }
  const pool = extraDb.getPool();
  await pool.query(
    "UPDATE " + LINKS + " SET refresh_token = NULL, status = 'off', last_error = '', updated_at = ? WHERE agent_code = ?",
    [db.nowDb(), kode]
  );
  await pool.query("UPDATE " + SURVEYS + " SET gcal_state = '', gcal_error = '' WHERE agent_code = ?", [kode]);
  return { ok: true };
}

// ---- events ----

function addMinutes(dateKey, time, minutes) {
  const start = Date.UTC(Number(dateKey.slice(0, 4)), Number(dateKey.slice(5, 7)) - 1, Number(dateKey.slice(8, 10)),
    Number(time.slice(0, 2)), Number(time.slice(3, 5)));
  return new Date(start + minutes * 60000).toISOString().slice(0, 19);
}

function eventBody(survey, listing) {
  const origin = String(process.env.PUBLIC_ORIGIN || "").trim().replace(/\/+$/, "");
  const klien = String(survey.lead_nama || survey.klien_nama || "Klien");
  const hp = String(survey.lead_hp || survey.klien_hp || "");
  const place = listing ? String(listing.area || listing.fileName || "") : "";
  const lines = ["Klien: " + klien + (hp ? " (" + hp + ")" : "")];
  if (listing) {
    lines.push("Listing: " + [listing.kategori, listing.tipe, listing.area].filter(Boolean).join(" · ")
      + (origin ? "\n" + origin + "/?id=" + encodeURIComponent(survey.file_id) : ""));
  }
  if (survey.catatan) lines.push("", String(survey.catatan));
  lines.push("", "Dari HEPI Management" + (origin ? ": " + origin + "/jadwal" : ""));
  const date = String(survey.survey_date).slice(0, 10);
  const time = String(survey.survey_time);
  return {
    summary: (survey.status === "selesai" ? "✓ " : "") + "Survey " + klien + (place ? " – " + place : ""),
    location: String(survey.lokasi || place || "") || undefined,
    description: lines.join("\n"),
    start: { dateTime: date + "T" + time + ":00", timeZone: TZ },
    end: { dateTime: addMinutes(date, time, Number(survey.durasi) || 60), timeZone: TZ },
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 60 }] },
    extendedProperties: { private: { hepiSurveyId: String(survey.id) } }
  };
}

async function setState(id, state, error, eventId) {
  const sets = ["gcal_state = ?", "gcal_error = ?"];
  const params = [state, String(error || "").slice(0, 255)];
  if (eventId !== undefined) {
    sets.push("gcal_event_id = ?");
    params.push(eventId);
  }
  params.push(id);
  await extraDb.getPool().query("UPDATE " + SURVEYS + " SET " + sets.join(", ") + " WHERE id = ?", params);
}

async function insertEvent(link, body) {
  try {
    return await gapi.insertEvent(link.token, link.calendarId, body);
  } catch (err) {
    if (errorKind(err) !== "gone") throw err;
  }
  // The agent deleted the HEPI Survey calendar: make it again. Its old
  // events went with it.
  const calendarId = await gapi.createCalendar(link.token);
  const pool = extraDb.getPool();
  await pool.query("UPDATE " + LINKS + " SET calendar_id = ?, updated_at = ? WHERE agent_code = ?", [calendarId, db.nowDb(), link.kode]);
  await pool.query(
    "UPDATE " + SURVEYS + " SET gcal_event_id = NULL, gcal_state = IF(gcal_state = 'ok', 'pending', gcal_state) WHERE agent_code = ?",
    [link.kode]
  );
  link.calendarId = calendarId;
  return gapi.insertEvent(link.token, calendarId, body);
}

// Brings one survey's event in line with the survey. Never throws.
async function syncOne(id) {
  if (!switchedOn() || !configured() || !extraDb.enabled()) return { state: "skipped" };
  const [rows] = await extraDb.getPool().query(
    "SELECT s.*, l.nama AS lead_nama, l.hp AS lead_hp FROM " + SURVEYS + " s"
      + " LEFT JOIN " + LEADS + " l ON l.id = s.lead_id AND l.agent_code = s.agent_code WHERE s.id = ?",
    [id]
  );
  if (!rows.length) return { state: "gone" };
  const survey = rows[0];
  let link = null;
  try {
    link = await getLink(survey.agent_code);
    if (!link || link.status !== "ok" || !link.calendarId) {
      if (survey.gcal_state) await setState(survey.id, "", "");
      return { state: "" };
    }
    if (survey.status === "batal") {
      if (survey.gcal_event_id) await withTimeout(gapi.deleteEvent(link.token, link.calendarId, survey.gcal_event_id), REQUEST_TIMEOUT_MS);
      await setState(survey.id, "ok", "", null);
      return { state: "ok" };
    }
    let listing = null;
    if (survey.file_id) {
      try { listing = await listings.cachedListing(survey.file_id); } catch (e) {}
    }
    const body = eventBody(survey, listing);
    let eventId = survey.gcal_event_id || "";
    if (eventId) {
      try {
        await withTimeout(gapi.updateEvent(link.token, link.calendarId, eventId, body), REQUEST_TIMEOUT_MS);
      } catch (err) {
        if (errorKind(err) !== "gone") throw err;
        eventId = "";
      }
    }
    if (!eventId) eventId = await withTimeout(insertEvent(link, body), REQUEST_TIMEOUT_MS * 2);
    await setState(survey.id, "ok", "", eventId);
    return { state: "ok", eventId };
  } catch (err) {
    const kind = errorKind(err);
    try {
      if (kind === "auth" && link) {
        await markLinkBroken(link.kode, err);
        await setState(survey.id, "pending", "Sambungan Google Calendar terputus.");
        return { state: "pending", kind };
      }
      if (kind === "retry") {
        await setState(survey.id, "pending", shortError(err));
        return { state: "pending", kind };
      }
      await setState(survey.id, "error", shortError(err));
    } catch (e) {}
    return { state: "error", kind };
  }
}

// A deleted survey: remove its event too.
async function deleteEventFor(agentCode, eventId) {
  if (!eventId || !switchedOn() || !configured() || !extraDb.enabled()) return;
  try {
    const link = await getLink(agentCode);
    if (!link || link.status !== "ok" || !link.calendarId) return;
    await withTimeout(gapi.deleteEvent(link.token, link.calendarId, eventId), REQUEST_TIMEOUT_MS);
  } catch (err) {
    if (errorKind(err) === "auth") {
      try { await markLinkBroken(codeOf(agentCode), err); } catch (e) {}
    }
  }
}

// Surveys waiting for Google. minAgeMs leaves alone a survey that was just
// changed (its own request is still syncing it).
async function syncPending(options) {
  options = options || {};
  const params = [];
  let where = "s.gcal_state = 'pending'";
  if (options.kode) {
    where += " AND s.agent_code = ?";
    params.push(codeOf(options.kode));
  }
  const minAgeMs = options.minAgeMs == null ? 2 * 60000 : options.minAgeMs;
  if (minAgeMs > 0) {
    where += " AND s.updated_at < ?";
    params.push(db.toDbDateTime(new Date(Date.now() - minAgeMs)));
  }
  where += " AND k.status = 'ok'";
  const [rows] = await extraDb.getPool().query(
    "SELECT s.id FROM " + SURVEYS + " s JOIN " + LINKS + " k ON k.agent_code = s.agent_code WHERE " + where
      + " ORDER BY s.survey_date ASC, s.id ASC LIMIT " + Number(options.limit || RETRY_BATCH),
    params
  );
  const result = { tried: rows.length, ok: 0, pending: 0, error: 0 };
  for (const row of rows) {
    const out = await syncOne(row.id);
    if (out.state === "ok") result.ok++;
    else if (out.state === "pending") result.pending++;
    else if (out.state === "error") result.error++;
  }
  return result;
}

async function handleRetryCron() {
  if (!switchedOn() || !configured()) return { ok: true, skipped: true, reason: "calendar_off" };
  if (!extraDb.enabled()) return { ok: true, skipped: true, reason: "no_database" };
  return Object.assign({ ok: true }, await syncPending({ limit: RETRY_BATCH }));
}

module.exports = {
  SCOPE,
  CALENDAR_NAME,
  configured,
  canUse,
  isConnected,
  statusFor,
  connectUrl,
  handleCallback,
  disconnect,
  syncOne,
  deleteEventFor,
  syncPending,
  handleRetryCron,
  eventBody,
  errorKind,
  encryptToken,
  decryptToken,
  gapi
};
