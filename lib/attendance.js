"use strict";

const sheets = require("./sheets");
const activityDb = require("./activityDb");
const extraDb = require("./extraDb");
const agents = require("./agents");
const settings = require("./settings");
const { writeMutex } = require("./lock");

// MySQL keeps these rows consistent by itself (one row per agent per day,
// enforced by a unique key), so saves only wait for each other with the
// Sheets backend. A long import holding the lock no longer delays them.
function writeLock(fn) {
  return activityDb.enabled() ? fn() : writeMutex.run(fn);
}
const {
  SHEET_NAMES,
  ATTENDANCE_OFFICE_IPS,
  ATTENDANCE_REQUIRE_OFFICE_IP,
  ATTENDANCE_OFFICE_LAT,
  ATTENDANCE_OFFICE_LON,
  ATTENDANCE_RADIUS_METERS
} = require("./config");
const { partsInTz, ymd } = require("./dates");

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function normalizeIp(value) {
  let ip = String(value || "").trim().toLowerCase();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  return ip;
}

function officeWifiAllowed(remoteIp) {
  if (!ATTENDANCE_REQUIRE_OFFICE_IP) return true;
  const normalized = normalizeIp(remoteIp);
  return !!normalized && ATTENDANCE_OFFICE_IPS.some((ip) => normalizeIp(ip) === normalized);
}

// The meeting schedule (Pengaturan) and whether it is open at `now`.
async function meetingTime(now) {
  const { meeting } = await settings.load();
  const parts = partsInTz(now || new Date());
  const date = ymd(now || new Date());
  return { date, parts, allowed: settings.isMeetingTime(meeting, parts), text: settings.meetingText(meeting), until: meeting.selesai, points: meeting.poin };
}

function distanceMeters(lat1, lon1, lat2, lon2) {
  const toRadians = (degrees) => degrees * Math.PI / 180;
  const earthRadius = 6371000;
  const deltaLat = toRadians(lat2 - lat1);
  const deltaLon = toRadians(lon2 - lon1);
  const a = Math.sin(deltaLat / 2) ** 2
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(deltaLon / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function officeLocation() {
  return {
    latitude: ATTENDANCE_OFFICE_LAT,
    longitude: ATTENDANCE_OFFICE_LON,
    radiusMeters: ATTENDANCE_RADIUS_METERS
  };
}

async function getAllRecords(range) {
  if (activityDb.enabled()) return activityDb.getAttendanceRows(range);
  await sheets.ensureMeetingAttendanceSheet();
  return sheets.getValues(SHEET_NAMES.MEETING_ATTENDANCE, "A1:H");
}

// Missed meetings with izin or sakit, recorded in Koreksi: [{ date, kode, jenis }].
async function getAbsences(range) {
  if (!extraDb.enabled()) return [];
  const [rows] = await extraDb.getPool().query(
    "SELECT DATE_FORMAT(absence_date, '%Y-%m-%d') AS date, agent_code, jenis FROM " + extraDb.TABLES.meetingAbsences.table
      + " WHERE absence_date >= ? AND absence_date < ?" + (range.agentCode ? " AND agent_code = ?" : ""),
    [range.fromDate, range.toDateExclusive].concat(range.agentCode ? [range.agentCode] : [])
  );
  return rows.map((row) => ({ date: String(row.date), kode: String(row.agent_code).toUpperCase().trim(), jenis: String(row.jenis) }));
}

function hasAttendance(values, date, agentCode) {
  const kode = String(agentCode || "").toUpperCase().trim();
  for (let i = 1; i < values.length; i++) {
    const row = values[i] || [];
    if (String(row[0] || "").trim() === date
      && String(row[1] || "").toUpperCase().trim() === kode) return true;
  }
  return false;
}

async function getStatus(agentCode, remoteIp, now) {
  const agent = await agents.requireAgent(agentCode);
  const meeting = await meetingTime(now || new Date());
  const networkAllowed = officeWifiAllowed(remoteIp);
  const eligible = meeting.allowed && networkAllowed;
  let alreadyMarked = false;
  if (eligible) {
    alreadyMarked = activityDb.enabled()
      ? await activityDb.hasAttendance(meeting.date, agent.kode || agentCode)
      : hasAttendance(await getAllRecords(), meeting.date, agent.kode || agentCode);
  }
  let reason = "ready";
  if (!meeting.allowed) reason = "outside_window";
  else if (!networkAllowed) reason = "outside_office_wifi";
  else if (alreadyMarked) reason = "already_marked";
  return {
    date: meeting.date,
    weekday: meeting.parts.weekday,
    timeAllowed: meeting.allowed,
    schedule: meeting.text,
    officeWifiAllowed: networkAllowed,
    requireOfficeIp: ATTENDANCE_REQUIRE_OFFICE_IP,
    eligible,
    alreadyMarked,
    reason,
    points: meeting.points,
    office: officeLocation(),
    nama: agent.nama || agent.kode
  };
}

// Until when ("22:30") the meeting check-in is open while this agent has not
// marked it yet, "" otherwise; for Pengingat. Where the agent is (Wi-Fi,
// location) is checked on the page.
async function openUntil(agent, now) {
  const meeting = await meetingTime(now);
  if (!meeting.allowed) return "";
  const marked = activityDb.enabled()
    ? await activityDb.hasAttendance(meeting.date, agent.kode)
    : hasAttendance(await getAllRecords(), meeting.date, agent.kode);
  return marked ? "" : meeting.until;
}

async function submit(agentCode, remoteIp, payload) {
  payload = payload || {};
  return writeLock(async () => {
    const agent = await agents.requireAgent(agentCode);
    const meeting = await meetingTime(new Date());
    if (!meeting.allowed) {
      throw httpError("Absensi hanya tersedia hari " + meeting.text + ".", 403);
    }
    if (!officeWifiAllowed(remoteIp)) {
      throw httpError("Hubungkan perangkat ke Wi-Fi kantor untuk melakukan absensi.", 403);
    }

    const latitude = Number(payload.latitude);
    const longitude = Number(payload.longitude);
    const accuracy = Number(payload.accuracy);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || !Number.isFinite(accuracy) || accuracy < 0) {
      throw httpError("Lokasi perangkat belum terbaca. Izinkan akses lokasi lalu coba lagi.", 400);
    }

    const distance = distanceMeters(latitude, longitude, ATTENDANCE_OFFICE_LAT, ATTENDANCE_OFFICE_LON);
    if (distance > ATTENDANCE_RADIUS_METERS) {
      throw httpError("Lokasi perangkat berada di luar radius kantor " + ATTENDANCE_RADIUS_METERS + " meter.", 403);
    }

    const kode = String(agent.kode || agentCode).toUpperCase().trim();
    const timestamp = new Date().toISOString();
    if (activityDb.enabled()) {
      try {
        await activityDb.addAttendance({
          date: meeting.date,
          kode,
          nama: agent.nama || kode,
          timestamp,
          points: meeting.points,
          ip: normalizeIp(remoteIp),
          distance: Math.round(distance),
          accuracy
        });
      } catch (error) {
        if (error && error.code === "ER_DUP_ENTRY") {
          throw httpError("Absensi meeting hari ini sudah tercatat. Poin tidak ditambahkan lagi.", 409);
        }
        throw error;
      }
    } else {
      const values = await getAllRecords();
      if (hasAttendance(values, meeting.date, kode)) {
        throw httpError("Absensi meeting hari ini sudah tercatat. Poin tidak ditambahkan lagi.", 409);
      }
      await sheets.appendValues(SHEET_NAMES.MEETING_ATTENDANCE, [[
        meeting.date,
        kode,
        agent.nama || kode,
        timestamp,
        meeting.points,
        normalizeIp(remoteIp),
        Math.round(distance),
        accuracy
      ]]);
    }
    return {
      ok: true,
      date: meeting.date,
      timestamp,
      points: meeting.points,
      distanceMeters: Math.round(distance)
    };
  });
}

module.exports = {
  getAllRecords,
  getAbsences,
  getStatus,
  openUntil,
  submit,
  distanceMeters,
  meetingTime
};
