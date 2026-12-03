"use strict";

// MySQL storage for Review Form (hepi_form_listings) and Review Revisi
// (hepi_listing_revisions). Returns the same object shapes as the Sheets
// rowToObj() helpers so the callers and the browser pages stay unchanged.

const db = require("./db");
const appDb = require("./appDb");

const FORM_TABLE = "hepi_form_listings";
const REVISION_TABLE = "hepi_listing_revisions";

const FORM_SELECT = "SELECT file_id, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal, agent_code, agent_name, "
  + "form_file_id, form_file_name, form_mime, property_file_id, narasi, status, feedback, created_at, updated_at, "
  + "folder_link, judul FROM " + FORM_TABLE;

const REVISION_SELECT = "SELECT revision_id, file_id, nama_listing, agent_code, agent_name, perubahan, foto_baru_id, "
  + "catatan, status, feedback, created_at, updated_at, narasi FROM " + REVISION_TABLE;

function text(value) {
  return value == null ? "" : String(value);
}

function requiredDateTime(value) {
  const dbValue = db.toDbDateTime(value);
  if (!dbValue) throw new Error("Invalid timestamp.");
  return dbValue;
}

function formFromDb(row) {
  return {
    fileId: text(row.file_id),
    tanggal: text(row.tanggal),
    kodeAgen: text(row.agent_code),
    namaAgen: text(row.agent_name),
    formFileId: text(row.form_file_id),
    formFileName: text(row.form_file_name),
    formMime: text(row.form_mime),
    propertyFileId: text(row.property_file_id),
    narasi: text(row.narasi),
    status: text(row.status) || "pending",
    feedback: text(row.feedback),
    dateCreated: db.fromDbDateTime(row.created_at),
    dateUpdated: db.fromDbDateTime(row.updated_at),
    folderLink: text(row.folder_link),
    judul: text(row.judul)
  };
}

function parsePerubahan(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function revisionFromDb(row) {
  return {
    revisionId: text(row.revision_id),
    fileId: text(row.file_id),
    namaListing: text(row.nama_listing),
    kodeAgen: text(row.agent_code),
    namaAgen: text(row.agent_name),
    perubahan: parsePerubahan(row.perubahan),
    fotoBaruId: text(row.foto_baru_id),
    catatan: text(row.catatan),
    status: text(row.status) || "pending",
    feedback: text(row.feedback),
    dateCreated: db.fromDbDateTime(row.created_at),
    dateUpdated: db.fromDbDateTime(row.updated_at),
    narasi: text(row.narasi)
  };
}

// --- Form Listing -----------------------------------------------------------

async function listForms(filter) {
  const params = [];
  let where = "";
  if (filter && filter.agentCode) {
    where = " WHERE agent_code = ?";
    params.push(filter.agentCode);
  }
  const [rows] = await appDb.getPool().query(FORM_SELECT + where + " ORDER BY created_at, file_id", params);
  return rows.map(formFromDb);
}

async function findForm(fileId) {
  const [rows] = await appDb.getPool().query(FORM_SELECT + " WHERE file_id = ? LIMIT 1", [String(fileId || "")]);
  return rows.length ? formFromDb(rows[0]) : null;
}

async function findFormsByFileRefs(ids) {
  const list = (ids || []).map((v) => String(v || "")).filter(Boolean);
  if (!list.length) return [];
  const [rows] = await appDb.getPool().query(
    FORM_SELECT + " WHERE form_file_id IN (?) OR property_file_id IN (?) LIMIT 20",
    [list, list]
  );
  return rows.map(formFromDb);
}

async function insertForm(obj) {
  await appDb.getPool().query(
    "INSERT INTO " + FORM_TABLE + " (file_id, tanggal, agent_code, agent_name, form_file_id, form_file_name, "
      + "form_mime, property_file_id, narasi, status, feedback, created_at, updated_at, folder_link, judul) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [
      obj.fileId, obj.tanggal, obj.kodeAgen, text(obj.namaAgen), text(obj.formFileId), text(obj.formFileName),
      text(obj.formMime), text(obj.propertyFileId), text(obj.narasi), obj.status || "pending", text(obj.feedback),
      requiredDateTime(obj.dateCreated), requiredDateTime(obj.dateUpdated), text(obj.folderLink), text(obj.judul)
    ]
  );
}

const FORM_UPDATE_COLUMNS = {
  formFileId: "form_file_id",
  formFileName: "form_file_name",
  formMime: "form_mime",
  propertyFileId: "property_file_id",
  narasi: "narasi",
  status: "status",
  feedback: "feedback",
  dateUpdated: "updated_at"
};

const REVISION_UPDATE_COLUMNS = {
  perubahan: "perubahan",
  fotoBaruId: "foto_baru_id",
  catatan: "catatan",
  status: "status",
  feedback: "feedback",
  dateUpdated: "updated_at",
  narasi: "narasi"
};

function updateParts(changes, columns) {
  const sets = [];
  const params = [];
  Object.keys(changes || {}).forEach((key) => {
    const column = columns[key];
    if (!column) throw new Error("Unsupported update field: " + key);
    let value = changes[key];
    if (key === "dateUpdated") value = requiredDateTime(value);
    else if (key === "perubahan") value = JSON.stringify(Array.isArray(value) ? value : []);
    else value = text(value);
    sets.push(column + " = ?");
    params.push(value);
  });
  if (!sets.length) throw new Error("Nothing to update.");
  return { sets, params };
}

async function updateForm(fileId, changes) {
  const { sets, params } = updateParts(changes, FORM_UPDATE_COLUMNS);
  await appDb.getPool().query(
    "UPDATE " + FORM_TABLE + " SET " + sets.join(", ") + " WHERE file_id = ?",
    params.concat([String(fileId || "")])
  );
}

// --- Revisions --------------------------------------------------------------

async function listRevisions(filter) {
  const params = [];
  const conditions = [];
  if (filter && filter.agentCode) {
    conditions.push("agent_code = ?");
    params.push(filter.agentCode);
  }
  if (filter && filter.updatedSince) {
    conditions.push("updated_at >= ?");
    params.push(requiredDateTime(filter.updatedSince));
  }
  if (filter && filter.status) {
    conditions.push("status = ?");
    params.push(filter.status);
  }
  const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
  const [rows] = await appDb.getPool().query(REVISION_SELECT + where + " ORDER BY created_at, revision_id", params);
  return rows.map(revisionFromDb);
}

async function findRevision(revisionId) {
  const [rows] = await appDb.getPool().query(REVISION_SELECT + " WHERE revision_id = ? LIMIT 1", [String(revisionId || "")]);
  return rows.length ? revisionFromDb(rows[0]) : null;
}

async function insertRevision(obj) {
  await appDb.getPool().query(
    "INSERT INTO " + REVISION_TABLE + " (revision_id, file_id, nama_listing, agent_code, agent_name, perubahan, "
      + "foto_baru_id, catatan, status, feedback, created_at, updated_at, narasi) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [
      obj.revisionId, obj.fileId, text(obj.namaListing), obj.kodeAgen, text(obj.namaAgen),
      JSON.stringify(Array.isArray(obj.perubahan) ? obj.perubahan : []), text(obj.fotoBaruId), text(obj.catatan),
      obj.status || "pending", text(obj.feedback), requiredDateTime(obj.dateCreated), requiredDateTime(obj.dateUpdated),
      text(obj.narasi)
    ]
  );
}

async function updateRevision(revisionId, changes) {
  const { sets, params } = updateParts(changes, REVISION_UPDATE_COLUMNS);
  await appDb.getPool().query(
    "UPDATE " + REVISION_TABLE + " SET " + sets.join(", ") + " WHERE revision_id = ?",
    params.concat([String(revisionId || "")])
  );
}

// Submissions and revision requests waiting for a reviewer (not those
// sent back to the agent), for the counts in the menu.
async function waitingCounts() {
  const pool = appDb.getPool();
  const [[forms], [revisions]] = await Promise.all([
    pool.query("SELECT COUNT(*) AS c FROM " + FORM_TABLE + " WHERE status NOT IN ('revisi', 'selesai')"),
    pool.query("SELECT COUNT(*) AS c FROM " + REVISION_TABLE + " WHERE status = 'pending'")
  ]);
  return { forms: Number(forms[0].c) || 0, revisions: Number(revisions[0].c) || 0 };
}

module.exports = {
  waitingCounts,
  listForms,
  findForm,
  findFormsByFileRefs,
  insertForm,
  updateForm,
  listRevisions,
  findRevision,
  insertRevision,
  updateRevision
};
