"use strict";

const db = require("./db");
const { ACTIVITY_HEADERS, MEETING_ATTENDANCE_HEADERS } = require("./config");

const ACTIVITY_TABLE = "hepi_daily_activity";
const ATTENDANCE_TABLE = "hepi_meeting_attendance";

function enabled() {
  return String(process.env.ACTIVITY_STORAGE || "sheets").trim().toLowerCase() === "mysql";
}

function getPool() {
  if (!enabled()) throw new Error("ACTIVITY_STORAGE is not set to mysql.");
  return db.getPool();
}

function asCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
}

function asSignedCount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : 0;
}

function asNullableNumber(value) {
  if (value === "" || value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function activityRow(row) {
  return [
    row.submitted_at || "",
    row.activity_date || "",
    row.agent_code || "",
    row.agent_name || "",
    row.listing_count,
    row.content_count,
    row.posting_count,
    row.survey_count,
    row.closing_count,
    row.listing_score == null ? "" : Number(row.listing_score),
    row.content_score == null ? "" : Number(row.content_score),
    row.posting_score == null ? "" : Number(row.posting_score),
    row.survey_score == null ? "" : Number(row.survey_score),
    row.closing_score == null ? "" : Number(row.closing_score),
    row.total_score == null ? "" : Number(row.total_score)
  ];
}

function attendanceRow(row) {
  return [
    row.attendance_date || "",
    row.agent_code || "",
    row.agent_name || "",
    row.submitted_at || "",
    row.points,
    row.ip_address || "",
    row.distance_meters,
    row.accuracy_meters == null ? "" : Number(row.accuracy_meters)
  ];
}

async function getActivityRows(range) {
  const params = [];
  const conditions = [];
  if (range && range.fromDate) {
    conditions.push("activity_date >= ?");
    params.push(range.fromDate);
  }
  if (range && range.date) {
    conditions.push("activity_date = ?");
    params.push(range.date);
  }
  if (range && range.toDateExclusive) {
    conditions.push("activity_date < ?");
    params.push(range.toDateExclusive);
  }
  if (range && range.agentCode) {
    conditions.push("agent_code = ?");
    params.push(range.agentCode);
  }
  const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
  const [rows] = await getPool().execute(
    "SELECT submitted_at, DATE_FORMAT(activity_date, '%Y-%m-%d') AS activity_date, agent_code, agent_name, "
      + "listing_count, content_count, posting_count, survey_count, closing_count, listing_score, content_score, "
      + "posting_score, survey_score, closing_score, total_score FROM " + ACTIVITY_TABLE
      + where + " ORDER BY activity_date, agent_code, id",
    params
  );
  return [ACTIVITY_HEADERS].concat(rows.map(activityRow));
}

async function getAttendanceRows(range) {
  const params = [];
  const conditions = [];
  if (range && range.fromDate) {
    conditions.push("attendance_date >= ?");
    params.push(range.fromDate);
  }
  if (range && range.toDateExclusive) {
    conditions.push("attendance_date < ?");
    params.push(range.toDateExclusive);
  }
  if (range && range.agentCode) {
    conditions.push("agent_code = ?");
    params.push(range.agentCode);
  }
  const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
  const [rows] = await getPool().execute(
    "SELECT DATE_FORMAT(attendance_date, '%Y-%m-%d') AS attendance_date, agent_code, agent_name, submitted_at, "
      + "points, ip_address, distance_meters, accuracy_meters FROM " + ATTENDANCE_TABLE
      + where + " ORDER BY attendance_date, agent_code, id",
    params
  );
  return [MEETING_ATTENDANCE_HEADERS].concat(rows.map(attendanceRow));
}

// Each agent's last day with activity filled in. A row with only a closing
// was made by the office, not by the agent.
async function getLastFilledDays() {
  const [rows] = await getPool().execute(
    "SELECT agent_code, DATE_FORMAT(MAX(activity_date), '%Y-%m-%d') AS last_day FROM " + ACTIVITY_TABLE
      + " WHERE listing_count <> 0 OR content_count <> 0 OR posting_count <> 0 OR survey_count <> 0 GROUP BY agent_code"
  );
  const last = {};
  rows.forEach((row) => { last[String(row.agent_code || "").toUpperCase().trim()] = String(row.last_day || ""); });
  return last;
}

async function checkSchema() {
  const db = getPool();
  await db.execute("SELECT id FROM " + ACTIVITY_TABLE + " LIMIT 0");
  await db.execute("SELECT id FROM " + ATTENDANCE_TABLE + " LIMIT 0");
}

async function getActivityRow(date, agentCode) {
  const [rows] = await getPool().execute(
    "SELECT submitted_at, DATE_FORMAT(activity_date, '%Y-%m-%d') AS activity_date, agent_code, agent_name, "
      + "listing_count, content_count, posting_count, survey_count, closing_count, listing_score, content_score, "
      + "posting_score, survey_score, closing_score, total_score FROM " + ACTIVITY_TABLE
      + " WHERE activity_date = ? AND agent_code = ? LIMIT 1",
    [date, agentCode]
  );
  return rows.length ? activityRow(rows[0]) : null;
}

// also(connection): more to save in the same transaction (the closing values).
async function addClosings(items, timestamp, also) {
  const connection = await getPool().getConnection();
  try {
    await connection.beginTransaction();
    for (const item of items) {
      await connection.execute(
        "INSERT INTO " + ACTIVITY_TABLE
          + " (submitted_at, activity_date, agent_code, agent_name, closing_count) VALUES (?, ?, ?, ?, ?) "
          + "ON DUPLICATE KEY UPDATE submitted_at = VALUES(submitted_at), agent_name = VALUES(agent_name), "
          + "closing_count = closing_count + VALUES(closing_count), total_score = NULL",
        [timestamp, item.dateKey, item.kode, item.nama, asCount(item.jumlah)]
      );
    }
    if (also) await also(connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// connection: inside a transaction, when something else is saved with it.
async function submitDailyActivity(record, connection) {
  const pool = connection || getPool();
  const update = await pool.execute(
    "UPDATE " + ACTIVITY_TABLE + " SET submitted_at = ?, listing_count = ?, content_count = ?, "
      + "posting_count = ?, survey_count = ?, agent_name = ?, total_score = NULL WHERE activity_date = ? AND agent_code = ? "
      + "AND listing_count = 0 AND content_count = 0 AND posting_count = 0 AND survey_count = 0",
    [record.timestamp, record.listing, record.konten, record.posting, record.survey, record.nama, record.date, record.kode]
  );
  if (update[0].affectedRows > 0) return { ok: true, updated: true, tanggal: record.date };

  const [insert] = await pool.execute(
    "INSERT INTO " + ACTIVITY_TABLE
      + " (submitted_at, activity_date, agent_code, agent_name, listing_count, content_count, posting_count, survey_count) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id",
    [record.timestamp, record.date, record.kode, record.nama, record.listing, record.konten, record.posting, record.survey]
  );
  if (insert.affectedRows === 1) return { ok: true, updated: false, tanggal: record.date };
  return { ok: false, alreadyFilled: true, tanggal: record.date };
}

async function hasAttendance(date, agentCode) {
  const [rows] = await getPool().execute(
    "SELECT 1 FROM " + ATTENDANCE_TABLE + " WHERE attendance_date = ? AND agent_code = ? LIMIT 1",
    [date, agentCode]
  );
  return rows.length > 0;
}

async function addAttendance(record) {
  await getPool().execute(
    "INSERT INTO " + ATTENDANCE_TABLE
      + " (attendance_date, agent_code, agent_name, submitted_at, points, ip_address, distance_meters, accuracy_meters) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [record.date, record.kode, record.nama, record.timestamp, record.points, record.ip, record.distance, record.accuracy]
  );
}

function normalizedActivityRow(row) {
  return [
    String(row[0] || ""), String(row[1] || ""), String(row[2] || "").toUpperCase().trim(), String(row[3] || ""),
    asSignedCount(row[4]), asSignedCount(row[5]), asSignedCount(row[6]), asSignedCount(row[7]), asSignedCount(row[8]),
    asNullableNumber(row[9]), asNullableNumber(row[10]), asNullableNumber(row[11]),
    asNullableNumber(row[12]), asNullableNumber(row[13]), asNullableNumber(row[14])
  ];
}

function normalizedAttendanceRow(row) {
  const ip = String(row[5] || "");
  if (Buffer.byteLength(ip, "utf8") > 45) throw new Error("Attendance IP exceeds 45 characters.");
  return [
    String(row[0] || ""), String(row[1] || "").toUpperCase().trim(), String(row[2] || ""), String(row[3] || ""),
    row[4] === "" || row[4] == null ? 100 : asCount(row[4]),
    ip, asCount(row[6]), asNullableNumber(row[7])
  ];
}

function makeInsertSql(table, columns, count) {
  const rowMarks = "(" + columns.map(() => "?").join(", ") + ")";
  return "INSERT INTO " + table + " (" + columns.join(", ") + ") VALUES "
    + Array.from({ length: count }, () => rowMarks).join(", ");
}

async function tableCount(connection, table) {
  const [rows] = await connection.execute("SELECT COUNT(*) AS row_count FROM " + table);
  return Number(rows[0].row_count || 0);
}

async function importRows(activityRows, attendanceRows) {
  const connection = await getPool().getConnection();
  const activityColumns = [
    "submitted_at", "activity_date", "agent_code", "agent_name", "listing_count", "content_count",
    "posting_count", "survey_count", "closing_count", "listing_score", "content_score", "posting_score",
    "survey_score", "closing_score", "total_score"
  ];
  const attendanceColumns = [
    "attendance_date", "agent_code", "agent_name", "submitted_at", "points", "ip_address", "distance_meters", "accuracy_meters"
  ];
  try {
    await connection.beginTransaction();
    const activityCount = await tableCount(connection, ACTIVITY_TABLE);
    const attendanceCount = await tableCount(connection, ATTENDANCE_TABLE);
    if (activityCount || attendanceCount) {
      throw new Error("Import stopped: destination tables are not empty. Existing data was left unchanged.");
    }
    const chunkSize = 250;
    for (let offset = 0; offset < activityRows.length; offset += chunkSize) {
      const chunk = activityRows.slice(offset, offset + chunkSize).map(normalizedActivityRow);
      const values = chunk.reduce((all, row) => all.concat(row), []);
      await connection.execute(makeInsertSql(ACTIVITY_TABLE, activityColumns, chunk.length), values);
    }
    for (let offset = 0; offset < attendanceRows.length; offset += chunkSize) {
      const chunk = attendanceRows.slice(offset, offset + chunkSize).map(normalizedAttendanceRow);
      const values = chunk.reduce((all, row) => all.concat(row), []);
      await connection.execute(makeInsertSql(ATTENDANCE_TABLE, attendanceColumns, chunk.length), values);
    }
    const importedActivity = await tableCount(connection, ACTIVITY_TABLE);
    const importedAttendance = await tableCount(connection, ATTENDANCE_TABLE);
    if (importedActivity !== activityRows.length || importedAttendance !== attendanceRows.length) {
      throw new Error("Import row counts do not match the source counts.");
    }
    await connection.commit();
    return { activity: importedActivity, attendance: importedAttendance };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function exportRows() {
  const [activity, attendance] = await Promise.all([getActivityRows(), getAttendanceRows()]);
  return {
    format: "hepi-activity-backup-v1",
    createdAt: new Date().toISOString(),
    activity: activity.slice(1),
    attendance: attendance.slice(1)
  };
}

async function closePool() {
  await db.closePool();
}

module.exports = {
  enabled,
  checkSchema,
  getActivityRows,
  getAttendanceRows,
  getLastFilledDays,
  getActivityRow,
  addClosings,
  submitDailyActivity,
  hasAttendance,
  addAttendance,
  importRows,
  exportRows,
  closePool
};
