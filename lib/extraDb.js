"use strict";

// MySQL tables for Log Harian, Pemilik and Leads:
//
//   hepi_admin_daily_log  one Log Harian per adminkantor per day
//   hepi_listing_owners   owner name and phone of a listing (or of a Tambah
//                         Listing submission that is not a listing yet)
//   hepi_leads            an agent's buyers and renters
//   hepi_lead_notes       a lead's timeline (notes and status changes)
//   hepi_lead_listings    listings offered to a lead
//   hepi_agent_prefs      an agent's own settings kept on the server (the
//                         "Kontak saya di narasi" text)
//   hepi_surveys          Jadwal Survey: an agent's survey appointments
//   hepi_calendar_links   an agent's Google Calendar connection (left out
//                         of backups: it holds a sign-in token)
//   hepi_saran            Saran: suggestions sent from the menu (their
//                         photos are in Drive)
//   hepi_buyer_needs      Kebutuhan Buyer: what a buyer is looking for
//   hepi_buyer_matches    listings known to match a buyer need (new ones
//                         bring a push)
//   hepi_rentals          TERSEWA: who rented out a Sewa listing and when
//                         the lease ends
//   hepi_announcements       Pengumuman Kantor (photos in Drive)
//   hepi_announcement_reads  who has read which announcement
//   hepi_area_geo         Peta Listing: the point on the map of every area
//                         text
//   hepi_favorites        Favorit: listings an agent keeps for themself
//   hepi_settings         Pengaturan: score weights and targets per month,
//                         and the meeting schedule
//   hepi_meeting_absences     izin and sakit for a meeting, from Koreksi
//   hepi_activity_corrections what Koreksi changed, by whom and why
//   hepi_goals, hepi_goal_months  Target: an agent's year and its months
//   hepi_activity_extra   leads per day, filled in with Aktivitas
//   hepi_closing_values   the transaction value of each closing
//   hepi_coach_messages   Coach AI: the chat (left out of backups)
//   hepi_ai_usage         how much each AI feature is used (left out of backups)
//
// They are created at startup when missing (ensureSchema; the same SQL is in
// database/work-schema.sql for a manual import). These features need MySQL:
// without it, or if the tables cannot be created, enabled() stays false and
// the pages say so instead of showing a form.

const db = require("./db");

function mysqlInUse() {
  return ["LISTING_STORAGE", "APP_DATA_STORAGE", "ACTIVITY_STORAGE"]
    .some((name) => String(process.env[name] || "").trim().toLowerCase() === "mysql");
}

const TABLE_OPTIONS = ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

// Backup sections, in restore order.
const TABLES = {
  adminLog: {
    table: "hepi_admin_daily_log",
    columns: ["id", "log_date", "agent_code", "agent_name", "jam_masuk", "jam_keluar", "aktivitas", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_admin_daily_log ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " log_date DATE NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " agent_name VARCHAR(160) NOT NULL DEFAULT '',"
      + " jam_masuk CHAR(5) NOT NULL,"
      + " jam_keluar CHAR(5) NOT NULL,"
      + " aktivitas TEXT NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " UNIQUE KEY ux_hepi_admin_daily_log_day (log_date, agent_code),"
      + " KEY ix_hepi_admin_daily_log_agent (agent_code, log_date)"
      + TABLE_OPTIONS
  },
  owners: {
    table: "hepi_listing_owners",
    columns: ["ref_type", "ref_id", "owner_name", "owner_hp", "updated_by", "updated_at", "komisi"],
    // Every column added later may be NULL, so a backup made before it can
    // still be restored.
    added: { komisi: "VARCHAR(60) NULL" },
    sql: "CREATE TABLE IF NOT EXISTS hepi_listing_owners ("
      + " ref_type VARCHAR(8) CHARACTER SET ascii NOT NULL,"
      + " ref_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
      + " owner_name VARCHAR(160) NOT NULL DEFAULT '',"
      + " owner_hp VARCHAR(32) NOT NULL DEFAULT '',"
      + " updated_by VARCHAR(32) NOT NULL DEFAULT '',"
      + " updated_at DATETIME(3) NOT NULL,"
      + " komisi VARCHAR(60) NULL,"
      + " PRIMARY KEY (ref_type, ref_id)"
      + TABLE_OPTIONS
  },
  leads: {
    table: "hepi_leads",
    columns: [
      "id", "agent_code", "nama", "hp", "sumber", "kebutuhan", "tipe", "area",
      "budget_min", "budget_max", "kamar_tidur", "catatan", "status", "is_hot",
      "next_followup", "created_at", "updated_at", "alasan_batal",
      "kamar_mandi", "lt_min", "furnished", "kriteria"
    ],
    added: {
      alasan_batal: "VARCHAR(255) NULL", kamar_mandi: "VARCHAR(8) NULL", lt_min: "INT UNSIGNED NULL",
      furnished: "VARCHAR(16) NULL", kriteria: "VARCHAR(1000) NULL"
    },
    sql: "CREATE TABLE IF NOT EXISTS hepi_leads ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " nama VARCHAR(160) NOT NULL,"
      + " hp VARCHAR(32) NOT NULL DEFAULT '',"
      + " sumber VARCHAR(64) NOT NULL DEFAULT '',"
      + " kebutuhan VARCHAR(8) NOT NULL DEFAULT '',"
      + " tipe VARCHAR(64) NOT NULL DEFAULT '',"
      + " area VARCHAR(160) NOT NULL DEFAULT '',"
      + " budget_min BIGINT UNSIGNED NULL,"
      + " budget_max BIGINT UNSIGNED NULL,"
      + " kamar_tidur VARCHAR(8) NOT NULL DEFAULT '',"
      + " catatan TEXT NOT NULL,"
      + " status VARCHAR(16) NOT NULL DEFAULT 'baru',"
      + " is_hot TINYINT(1) NOT NULL DEFAULT 0,"
      + " next_followup DATE NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " alasan_batal VARCHAR(255) NULL,"
      + " kamar_mandi VARCHAR(8) NULL,"
      + " lt_min INT UNSIGNED NULL,"
      + " furnished VARCHAR(16) NULL,"
      + " kriteria VARCHAR(1000) NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_leads_agent (agent_code, updated_at),"
      + " KEY ix_hepi_leads_followup (next_followup, agent_code)"
      + TABLE_OPTIONS
  },
  leadNotes: {
    table: "hepi_lead_notes",
    columns: ["id", "lead_id", "agent_code", "kind", "note", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_lead_notes ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " lead_id BIGINT UNSIGNED NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " kind VARCHAR(16) NOT NULL DEFAULT 'note',"
      + " note TEXT NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_lead_notes_lead (lead_id, created_at)"
      + TABLE_OPTIONS
  },
  leadListings: {
    table: "hepi_lead_listings",
    columns: ["lead_id", "file_id", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_lead_listings ("
      + " lead_id BIGINT UNSIGNED NOT NULL,"
      + " file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (lead_id, file_id),"
      + " KEY ix_hepi_lead_listings_file (file_id)"
      + TABLE_OPTIONS
  },
  prefs: {
    table: "hepi_agent_prefs",
    columns: ["agent_code", "contact_template", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_agent_prefs ("
      + " agent_code VARCHAR(32) NOT NULL,"
      + " contact_template TEXT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (agent_code)"
      + TABLE_OPTIONS
  },
  surveys: {
    table: "hepi_surveys",
    columns: [
      "id", "agent_code", "lead_id", "klien_nama", "klien_hp", "survey_date", "survey_time", "durasi",
      "file_id", "lokasi", "catatan", "status", "gcal_event_id", "gcal_state", "gcal_error", "created_at", "updated_at",
      "hasil", "hasil_catatan"
    ],
    // How the survey went, filled in after it (NULL: not told yet).
    added: { hasil: "VARCHAR(16) NULL", hasil_catatan: "VARCHAR(1000) NULL" },
    sql: "CREATE TABLE IF NOT EXISTS hepi_surveys ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " lead_id BIGINT UNSIGNED NULL,"
      + " klien_nama VARCHAR(160) NOT NULL DEFAULT '',"
      + " klien_hp VARCHAR(32) NOT NULL DEFAULT '',"
      + " survey_date DATE NOT NULL,"
      + " survey_time CHAR(5) NOT NULL,"
      + " durasi SMALLINT UNSIGNED NOT NULL DEFAULT 60,"
      + " file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,"
      + " lokasi VARCHAR(255) NOT NULL DEFAULT '',"
      + " catatan TEXT NOT NULL,"
      + " status VARCHAR(12) NOT NULL DEFAULT 'terjadwal',"
      + " gcal_event_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,"
      + " gcal_state VARCHAR(12) NOT NULL DEFAULT '',"
      + " gcal_error VARCHAR(255) NOT NULL DEFAULT '',"
      + " created_at DATETIME(3) NOT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " hasil VARCHAR(16) NULL,"
      + " hasil_catatan VARCHAR(1000) NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_surveys_agent (agent_code, survey_date),"
      + " KEY ix_hepi_surveys_day (survey_date, status),"
      + " KEY ix_hepi_surveys_lead (lead_id),"
      + " KEY ix_hepi_surveys_gcal (gcal_state)"
      + TABLE_OPTIONS
  },
  calendarLinks: {
    table: "hepi_calendar_links",
    backup: false,
    columns: ["agent_code", "google_email", "refresh_token", "calendar_id", "status", "last_error", "connected_at", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_calendar_links ("
      + " agent_code VARCHAR(32) NOT NULL,"
      + " google_email VARCHAR(255) NOT NULL DEFAULT '',"
      + " refresh_token TEXT NULL,"
      + " calendar_id VARCHAR(255) NOT NULL DEFAULT '',"
      + " status VARCHAR(12) NOT NULL DEFAULT 'off',"
      + " last_error VARCHAR(255) NOT NULL DEFAULT '',"
      + " connected_at DATETIME(3) NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (agent_code)"
      + TABLE_OPTIONS
  },
  saran: {
    table: "hepi_saran",
    columns: ["id", "agent_code", "agent_name", "isi", "folder_id", "photo_ids", "created_at", "status", "balasan", "handled_by", "handled_at"],
    // What super codes did with it (status NULL: nothing yet).
    added: {
      status: "VARCHAR(12) NULL",
      balasan: "VARCHAR(1000) NULL",
      handled_by: "VARCHAR(32) NULL",
      handled_at: "DATETIME(3) NULL"
    },
    sql: "CREATE TABLE IF NOT EXISTS hepi_saran ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " agent_name VARCHAR(160) NOT NULL DEFAULT '',"
      + " isi TEXT NOT NULL,"
      + " folder_id VARCHAR(128) NOT NULL DEFAULT '',"
      + " photo_ids TEXT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " status VARCHAR(12) NULL,"
      + " balasan VARCHAR(1000) NULL,"
      + " handled_by VARCHAR(32) NULL,"
      + " handled_at DATETIME(3) NULL,"
      + " PRIMARY KEY (id),"
      + " KEY idx_saran_agent (agent_code, created_at),"
      + " KEY idx_saran_created (created_at)"
      + TABLE_OPTIONS
  },
  // Kebutuhan Buyer (lib/buyer.js): what a buyer is looking for, and the
  // listings already known to match it.
  buyerNeeds: {
    table: "hepi_buyer_needs",
    columns: [
      "id", "agent_code", "lead_id", "nama", "kategori", "tipe", "area", "harga_min", "harga_max",
      "lt_min", "lb_min", "kt_min", "km_min", "hadap", "furnished", "catatan", "status",
      "expires_at", "baseline_at", "created_at", "updated_at"
    ],
    sql: "CREATE TABLE IF NOT EXISTS hepi_buyer_needs ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " lead_id BIGINT UNSIGNED NULL,"
      + " nama VARCHAR(160) NOT NULL DEFAULT '',"
      + " kategori VARCHAR(8) NOT NULL DEFAULT '',"
      + " tipe VARCHAR(255) NOT NULL DEFAULT '',"
      + " area VARCHAR(255) NOT NULL DEFAULT '',"
      + " harga_min BIGINT UNSIGNED NULL,"
      + " harga_max BIGINT UNSIGNED NULL,"
      + " lt_min INT UNSIGNED NULL,"
      + " lb_min INT UNSIGNED NULL,"
      + " kt_min SMALLINT UNSIGNED NULL,"
      + " km_min SMALLINT UNSIGNED NULL,"
      + " hadap VARCHAR(160) NOT NULL DEFAULT '',"
      + " furnished VARCHAR(16) NOT NULL DEFAULT '',"
      + " catatan TEXT NULL,"
      + " status VARCHAR(12) NOT NULL DEFAULT 'aktif',"
      + " expires_at DATETIME(3) NOT NULL,"
      + " baseline_at DATETIME(3) NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_buyer_needs_agent (agent_code, status, updated_at),"
      + " KEY ix_hepi_buyer_needs_active (status, expires_at),"
      + " KEY ix_hepi_buyer_needs_lead (lead_id)"
      + TABLE_OPTIONS
  },
  buyerMatches: {
    table: "hepi_buyer_matches",
    columns: ["need_id", "file_id", "kind", "matched_at", "seen"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_buyer_matches ("
      + " need_id BIGINT UNSIGNED NOT NULL,"
      + " file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
      + " kind VARCHAR(8) NOT NULL DEFAULT 'awal',"
      + " matched_at DATETIME(3) NOT NULL,"
      + " seen TINYINT(1) NOT NULL DEFAULT 0,"
      + " PRIMARY KEY (need_id, file_id),"
      + " KEY ix_hepi_buyer_matches_unseen (need_id, seen)"
      + TABLE_OPTIONS
  },
  // TERSEWA (lib/rentals.js). The listing's own "sold" flag says whether it
  // is rented out; this only adds the lease. sent_* are the reminders that
  // went out (or were already past when the dates were entered).
  rentals: {
    table: "hepi_rentals",
    columns: [
      "file_id", "marked_by", "rented_by", "remind", "start_date", "months", "end_date",
      "sent_3m", "sent_2m", "sent_1m", "sent_end", "created_at", "updated_at", "lead_id", "keterangan"
    ],
    added: {
      lead_id: "BIGINT UNSIGNED NULL",
      keterangan: "VARCHAR(1000) NULL"
    },
    sql: "CREATE TABLE IF NOT EXISTS hepi_rentals ("
      + " file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
      + " marked_by VARCHAR(32) NOT NULL,"
      + " rented_by VARCHAR(8) NOT NULL DEFAULT 'saya',"
      + " remind TINYINT(1) NOT NULL DEFAULT 0,"
      + " start_date DATE NULL,"
      + " months SMALLINT UNSIGNED NULL,"
      + " end_date DATE NULL,"
      + " sent_3m TINYINT(1) NOT NULL DEFAULT 0,"
      + " sent_2m TINYINT(1) NOT NULL DEFAULT 0,"
      + " sent_1m TINYINT(1) NOT NULL DEFAULT 0,"
      + " sent_end TINYINT(1) NOT NULL DEFAULT 0,"
      + " created_at DATETIME(3) NOT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " lead_id BIGINT UNSIGNED NULL,"
      + " keterangan VARCHAR(1000) NULL,"
      + " PRIMARY KEY (file_id),"
      + " KEY ix_hepi_rentals_end (remind, end_date)"
      + TABLE_OPTIONS
  },
  // targets: the roles it is for, "agent,admin,adminkantor".
  announcements: {
    table: "hepi_announcements",
    columns: [
      "id", "agent_code", "agent_name", "judul", "isi", "penting", "sematkan", "sampai",
      "targets", "folder_id", "photo_ids", "created_at", "updated_at"
    ],
    sql: "CREATE TABLE IF NOT EXISTS hepi_announcements ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " agent_name VARCHAR(160) NOT NULL DEFAULT '',"
      + " judul VARCHAR(160) NOT NULL,"
      + " isi TEXT NOT NULL,"
      + " penting TINYINT(1) NOT NULL DEFAULT 0,"
      + " sematkan TINYINT(1) NOT NULL DEFAULT 0,"
      + " sampai DATE NULL,"
      + " targets VARCHAR(64) CHARACTER SET ascii NOT NULL,"
      + " folder_id VARCHAR(128) NOT NULL DEFAULT '',"
      + " photo_ids TEXT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_announcements_created (created_at)"
      + TABLE_OPTIONS
  },
  announcementReads: {
    table: "hepi_announcement_reads",
    columns: ["announcement_id", "agent_code", "read_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_announcement_reads ("
      + " announcement_id BIGINT UNSIGNED NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " read_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (announcement_id, agent_code)"
      + TABLE_OPTIONS
  },
  // Peta Listing (lib/areaGeo.js). area_key is the area text in lower case;
  // lat and lon are empty while source is "notfound".
  areaGeo: {
    table: "hepi_area_geo",
    columns: ["area_key", "area_text", "lat", "lon", "source", "tries", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_area_geo ("
      + " area_key VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,"
      + " area_text VARCHAR(255) NOT NULL,"
      + " lat DOUBLE NULL,"
      + " lon DOUBLE NULL,"
      + " source VARCHAR(8) CHARACTER SET ascii NOT NULL,"
      + " tries SMALLINT UNSIGNED NOT NULL DEFAULT 0,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (area_key)"
      + TABLE_OPTIONS
  },
  favorites: {
    table: "hepi_favorites",
    columns: ["agent_code", "file_id", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_favorites ("
      + " agent_code VARCHAR(32) NOT NULL,"
      + " file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (agent_code, file_id),"
      + " KEY ix_hepi_favorites_file (file_id)"
      + TABLE_OPTIONS
  },
  // Pengaturan (lib/settings.js). name: "skor:2027-01" (weights and targets
  // from that month on) or "meeting"; value is JSON.
  settings: {
    table: "hepi_settings",
    columns: ["name", "value", "updated_by", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_settings ("
      + " name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,"
      + " value TEXT NOT NULL,"
      + " updated_by VARCHAR(32) NOT NULL DEFAULT '',"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (name)"
      + TABLE_OPTIONS
  },
  // Koreksi (lib/koreksi.js). Someone who attended is in
  // hepi_meeting_attendance; this is only for izin and sakit.
  meetingAbsences: {
    table: "hepi_meeting_absences",
    columns: ["absence_date", "agent_code", "agent_name", "jenis", "created_by", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_meeting_absences ("
      + " absence_date DATE NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " agent_name VARCHAR(160) NOT NULL DEFAULT '',"
      + " jenis VARCHAR(8) CHARACTER SET ascii NOT NULL,"
      + " created_by VARCHAR(32) NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (absence_date, agent_code)"
      + TABLE_OPTIONS
  },
  // sebelum and sesudah are the texts Koreksi shows ("Listing 2, Konten 5").
  corrections: {
    table: "hepi_activity_corrections",
    columns: ["id", "jenis", "tanggal", "agent_code", "agent_name", "sebelum", "sesudah", "alasan", "corrected_by", "created_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_activity_corrections ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " jenis VARCHAR(12) CHARACTER SET ascii NOT NULL,"
      + " tanggal DATE NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " agent_name VARCHAR(160) NOT NULL DEFAULT '',"
      + " sebelum VARCHAR(255) NOT NULL DEFAULT '',"
      + " sesudah VARCHAR(255) NOT NULL DEFAULT '',"
      + " alasan VARCHAR(255) NOT NULL DEFAULT '',"
      + " corrected_by VARCHAR(32) NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_activity_corrections_created (created_at)"
      + TABLE_OPTIONS
  },
  // Target: an agent's year. total is fixed once locked_at is set; HPSAM or
  // HPELS can clear it after a typing mistake. profil: the answers (JSON) the
  // other targets were worked out from.
  goals: {
    table: "hepi_goals",
    columns: ["agent_code", "tahun", "total", "mulai", "locked_at", "unlocked_by", "unlocked_at", "profil", "created_at", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_goals ("
      + " agent_code VARCHAR(32) NOT NULL,"
      + " tahun SMALLINT UNSIGNED NOT NULL,"
      + " total BIGINT UNSIGNED NOT NULL,"
      + " mulai TINYINT UNSIGNED NOT NULL DEFAULT 1,"
      + " locked_at DATETIME(3) NULL,"
      + " unlocked_by VARCHAR(32) NULL,"
      + " unlocked_at DATETIME(3) NULL,"
      + " profil TEXT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (agent_code, tahun)"
      + TABLE_OPTIONS
  },
  // The months of a Target year. nilai adds up to hepi_goals.total.
  goalMonths: {
    table: "hepi_goal_months",
    columns: ["agent_code", "tahun", "bulan", "nilai", "lead_target", "survey_target", "listing_target", "closing_target"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_goal_months ("
      + " agent_code VARCHAR(32) NOT NULL,"
      + " tahun SMALLINT UNSIGNED NOT NULL,"
      + " bulan TINYINT UNSIGNED NOT NULL,"
      + " nilai BIGINT UNSIGNED NOT NULL DEFAULT 0,"
      + " lead_target INT UNSIGNED NULL,"
      + " survey_target INT UNSIGNED NULL,"
      + " listing_target INT UNSIGNED NULL,"
      + " closing_target INT UNSIGNED NULL,"
      + " PRIMARY KEY (agent_code, tahun, bulan)"
      + TABLE_OPTIONS
  },
  // What Aktivitas asks for besides the columns of hepi_daily_activity. Kept
  // apart so the scores and the older imports never see it.
  activityExtra: {
    table: "hepi_activity_extra",
    columns: ["activity_date", "agent_code", "lead_count", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_activity_extra ("
      + " activity_date DATE NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " lead_count INT NOT NULL DEFAULT 0,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (activity_date, agent_code),"
      + " KEY ix_hepi_activity_extra_agent (agent_code, activity_date)"
      + TABLE_OPTIONS
  },
  // The transaction value of a closing, one row each. How many closings there
  // were stays closing_count in hepi_daily_activity (the scores use it).
  closingValues: {
    table: "hepi_closing_values",
    columns: ["id", "closing_date", "agent_code", "nilai", "kategori", "created_by", "created_at", "updated_by", "updated_at"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_closing_values ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " closing_date DATE NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " nilai BIGINT UNSIGNED NOT NULL,"
      + " kategori VARCHAR(8) CHARACTER SET ascii NOT NULL,"
      + " created_by VARCHAR(32) NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " updated_by VARCHAR(32) NOT NULL,"
      + " updated_at DATETIME(3) NOT NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_closing_values_agent (agent_code, closing_date),"
      + " KEY ix_hepi_closing_values_day (closing_date)"
      + TABLE_OPTIONS
  },
  // Coach AI: an agent's own chat, with client names and numbers already taken
  // out. Not in backups: it is private and can be deleted by the agent.
  // dari_leads: this message is about the agent's leads, so it may go to
  // Claude but never to a spare provider.
  coachMessages: {
    table: "hepi_coach_messages",
    backup: false,
    columns: ["id", "agent_code", "role", "isi", "created_at", "dari_leads"],
    added: { dari_leads: "TINYINT UNSIGNED NULL" },
    sql: "CREATE TABLE IF NOT EXISTS hepi_coach_messages ("
      + " id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " role VARCHAR(12) CHARACTER SET ascii NOT NULL,"
      + " isi TEXT NOT NULL,"
      + " created_at DATETIME(3) NOT NULL,"
      + " dari_leads TINYINT UNSIGNED NULL,"
      + " PRIMARY KEY (id),"
      + " KEY ix_hepi_coach_messages_agent (agent_code, id)"
      + TABLE_OPTIONS
  },
  // Per (WIB) day, agent and AI feature (lib/aiUsage.js): answers given, how
  // many of those by a spare provider, how many failed on a balance, quota or
  // rate limit, the tokens, and the estimated cost in millionths of a dollar.
  // It takes over from hepi_coach_usage, which is left as it is.
  aiUsage: {
    table: "hepi_ai_usage",
    backup: false,
    columns: ["usage_date", "agent_code", "fitur", "jumlah", "cadangan", "gagal", "token_masuk", "token_keluar", "biaya"],
    sql: "CREATE TABLE IF NOT EXISTS hepi_ai_usage ("
      + " usage_date DATE NOT NULL,"
      + " agent_code VARCHAR(32) NOT NULL,"
      + " fitur VARCHAR(16) CHARACTER SET ascii NOT NULL,"
      + " jumlah INT UNSIGNED NOT NULL DEFAULT 0,"
      + " cadangan INT UNSIGNED NOT NULL DEFAULT 0,"
      + " gagal INT UNSIGNED NOT NULL DEFAULT 0,"
      + " token_masuk BIGINT UNSIGNED NOT NULL DEFAULT 0,"
      + " token_keluar BIGINT UNSIGNED NOT NULL DEFAULT 0,"
      + " biaya BIGINT UNSIGNED NOT NULL DEFAULT 0,"
      + " PRIMARY KEY (usage_date, agent_code, fitur)"
      + TABLE_OPTIONS
  }
};

let available = false;

function enabled() {
  return available;
}

function getPool() {
  return db.getPool();
}

// CREATE TABLE IF NOT EXISTS leaves a table that is already there as it is, so
// columns added later (spec.added) are put in here.
async function addMissingColumns(spec) {
  if (!spec.added) return;
  const [rows] = await db.getPool().query("SHOW COLUMNS FROM " + spec.table);
  const present = rows.map((row) => String(row.Field).toLowerCase());
  for (const column of Object.keys(spec.added)) {
    if (present.indexOf(column) >= 0) continue;
    try {
      await db.getPool().query("ALTER TABLE " + spec.table + " ADD COLUMN " + column + " " + spec.added[column]);
    } catch (err) {
      // Another process of the app, starting at the same time, was first.
      if (!err || err.code !== "ER_DUP_FIELDNAME") throw err;
    }
  }
}

// Never throws: on failure the three features stay unavailable and the rest
// of the app runs as before.
async function ensureSchema(log) {
  if (!mysqlInUse()) {
    available = false;
    return { ok: false, reason: "mysql not in use" };
  }
  try {
    for (const key of Object.keys(TABLES)) {
      await db.getPool().query(TABLES[key].sql);
      await addMissingColumns(TABLES[key]);
    }
    available = true;
  } catch (err) {
    available = false;
    if (log && log.warn) {
      log.warn({ err: err && err.message }, "Log Harian / Pemilik / Leads tables could not be created; these features stay off.");
    }
  }
  return { ok: available };
}

function unavailableError() {
  const err = new Error("Fitur ini butuh database MySQL. Hubungi admin.");
  err.statusCode = 503;
  return err;
}

function requireEnabled() {
  if (!available) throw unavailableError();
}

// For tests: pretend the tables exist (or not).
function setAvailableForTests(value) {
  available = !!value;
}

// Tables marked backup: false (sign-in tokens) are never exported; after a
// restore, agents connect their calendar again.
function backupKeys() {
  return Object.keys(TABLES).filter((key) => TABLES[key].backup !== false);
}

async function exportRows() {
  const pool = db.getPool();
  const result = {};
  for (const key of backupKeys()) {
    const spec = TABLES[key];
    const [rows] = await pool.query("SELECT " + spec.columns.join(", ") + " FROM " + spec.table);
    result[key] = rows.map((row) => {
      const out = {};
      spec.columns.forEach((column) => { out[column] = row[column] == null ? null : row[column]; });
      return out;
    });
  }
  return result;
}

async function tableCount(connection, table) {
  const [rows] = await connection.query("SELECT COUNT(*) AS row_count FROM " + table);
  return Number(rows[0].row_count || 0);
}

// Restores every given section in one transaction. The tables are created
// first if needed and must be empty, so a repeated run never duplicates or
// overwrites data.
async function importRows(sections) {
  const keys = backupKeys().filter((key) => sections && Array.isArray(sections[key]));
  Object.keys(sections || {}).forEach((key) => {
    if (!TABLES[key] || TABLES[key].backup === false) throw new Error("Unknown table section: " + key);
  });
  for (const key of keys) {
    await db.getPool().query(TABLES[key].sql);
    await addMissingColumns(TABLES[key]);
  }
  return db.withTransaction(async (connection) => {
    for (const key of keys) {
      if (await tableCount(connection, TABLES[key].table)) {
        throw new Error("Import stopped: table " + TABLES[key].table + " is not empty. Existing data was left unchanged.");
      }
    }
    const counts = {};
    const chunkSize = 100;
    for (const key of keys) {
      const spec = TABLES[key];
      const rows = sections[key];
      const marks = "(" + spec.columns.map(() => "?").join(", ") + ")";
      for (let offset = 0; offset < rows.length; offset += chunkSize) {
        const chunk = rows.slice(offset, offset + chunkSize);
        const values = [];
        chunk.forEach((row) => {
          spec.columns.forEach((column) => { values.push(row[column] === undefined ? null : row[column]); });
        });
        await connection.query("INSERT INTO " + spec.table + " (" + spec.columns.join(", ") + ") VALUES "
          + chunk.map(() => marks).join(", "), values);
      }
      counts[key] = await tableCount(connection, spec.table);
      if (counts[key] !== rows.length) {
        throw new Error("Import row count for " + spec.table + " does not match the source.");
      }
    }
    return counts;
  });
}

module.exports = {
  TABLES,
  enabled,
  getPool,
  ensureSchema,
  requireEnabled,
  unavailableError,
  setAvailableForTests,
  exportRows,
  importRows
};
