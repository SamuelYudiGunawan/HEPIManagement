"use strict";

const path = require("path");

const SHEET_NAMES = {
  PROPERTIES: "Data Properti",
  AGENTS: "Data Agen",
  LOG_SOLD: "LOG SOLD",
  DAILY_ACTIVITY: "Daily Activity",
  FORM_LISTING_QUEUE: "Form Listing Queue",
  REVISIONS: "Revisi Listing",
  PUSH_SUBSCRIPTIONS: "Push Subscriptions",
  NOTIFICATIONS: "Notifications",
  ACTIVITY_REMINDERS: "Activity Reminders",
  MEETING_ATTENDANCE: "Absensi Meeting",
  LOG_HOT: "LOG HOT"
};

const PROPERTY_HEADERS = [
  "file_id", "file_name", "kategori", "tipe", "area", "harga",
  "luas_tanah", "luas_bangunan", "kamar_tidur", "kamar_mandi",
  "listrik", "sumber_air", "furnished", "full_bangunan", "hadap",
  "garasi", "sertifikat", "kontak", "agen", "bulantahun",
  "thumbnail", "folder_link", "sold", "date_created",
  "harga_per_m2", "hot", "tanggal_ditandai_hot", "last_updated"
];

const ACTIVITY_HEADERS = [
  "timestamp", "tanggal", "kode_agen", "nama_agen",
  "listing", "konten", "posting", "survey", "closing",
  "skor_listing", "skor_konten", "skor_posting", "skor_survey", "skor_closing", "skor_total"
];

const AGENT_HEADERS = ["kode_agen", "nama_agen", "pin", "status", "hp", "active", "email"];

const LOG_SOLD_HEADERS = ["Tanggal", "Nama Agen", "Kode Agen", "File ID", "Nama Listing", "Aksi"];
const LOG_HOT_HEADERS = ["timestamp_utc", "nama_agen", "kode_agen", "file_id", "nama_listing", "aksi"];

// "judul" is appended last (not inserted among the existing columns) so a
// production sheet with rows already in it doesn't get its later columns
// silently shifted out of alignment — ensureSheet only ever repairs the
// header row, never re-shuffles existing data rows to match a new order.
const FORM_LISTING_HEADERS = [
  "file_id", "tanggal", "kode_agen", "nama_agen",
  "form_file_id", "form_file_name", "form_mime", "property_file_id",
  "narasi", "status", "feedback", "date_created", "date_updated", "folder_link",
  "judul"
];

// revision_id is its own unique key — file_id is the TARGET listing, which
// isn't unique per row (a listing can have multiple revision requests over
// time), so it can't be used on its own to address one specific request.
const REVISION_HEADERS = [
  "revision_id", "file_id", "nama_listing", "kode_agen", "nama_agen",
  "perubahan", "foto_baru_id", "catatan",
  "status", "feedback", "date_created", "date_updated", "narasi"
];

// Single source of truth for which "Data Properti" fields a revision
// request can touch, and how each one's narrative line gets rewritten.
// kind:
//   "harga"     — its own multi-line block replace (parser.replaceHargaBlock_)
//   "furnished" — bare word line, no "label value" pair (parser.replaceFurnishedLine_)
//   "garasi"    — "label value" but formatted via parser's parkLine_ ("N mobil")
//   "labeled"   — generic "Label value[suffix]" line (parser.replaceLabeledLine_)
//   "area"      — rewrites the "di <area>" tail of the opening line
//                 (parser.replaceAreaLine_); also best-effort renames the
//                 listing's Drive folder/.txt/.png (listings.renameListingFolderForArea)
const REVISABLE_FIELDS = {
  area: { label: "Area", sheetCol: "area", kind: "area" },
  harga: { label: "Harga", sheetCol: "harga", kind: "harga" },
  luas_tanah: { label: "Luas Tanah", sheetCol: "luas_tanah", kind: "labeled", suffix: " m²" },
  luas_bangunan: { label: "Luas Bangunan", sheetCol: "luas_bangunan", kind: "labeled", suffix: " m²" },
  kamar_tidur: { label: "Kamar Tidur", sheetCol: "kamar_tidur", kind: "labeled" },
  kamar_mandi: { label: "Kamar Mandi", sheetCol: "kamar_mandi", kind: "labeled" },
  listrik: { label: "Listrik", sheetCol: "listrik", kind: "labeled", suffix: " Watt" },
  sumber_air: { label: "Air", sheetCol: "sumber_air", kind: "labeled" },
  sertifikat: { label: "Sertifikat", sheetCol: "sertifikat", kind: "labeled" },
  hadap: { label: "Hadap", sheetCol: "hadap", kind: "labeled" },
  garasi: { label: "Garasi", sheetCol: "garasi", kind: "garasi" },
  furnished: { label: "Furnished", sheetCol: "furnished", kind: "furnished" }
};

// One row per (agent, device) — an agent logged in on two phones/browsers
// gets two rows, both notified. "endpoint" (the push service URL the
// browser gave us) is the natural unique key per device/browser install.
const PUSH_SUBSCRIPTION_HEADERS = ["kode_agen", "endpoint", "p256dh", "auth", "user_agent", "date_created"];
const NOTIFICATION_HEADERS = ["notification_id", "kode_agen", "title", "body", "url", "date_created"];
const ACTIVITY_REMINDER_HEADERS = ["reminder_id", "tanggal", "kode_agen", "date_sent"];
const MEETING_ATTENDANCE_HEADERS = [
  "tanggal", "kode_agen", "nama_agen", "timestamp", "skor",
  "ip", "jarak_meter", "akurasi_meter"
];

const ATTENDANCE_POINTS = 100;
const ATTENDANCE_OFFICE_IPS = String(process.env.ATTENDANCE_OFFICE_IPS || "182.253.58.67")
  .split(/[;,\s]+/).map((value) => value.trim()).filter(Boolean);
const ATTENDANCE_REQUIRE_OFFICE_IP = String(process.env.ATTENDANCE_REQUIRE_OFFICE_IP || "true").toLowerCase() !== "false";
const ATTENDANCE_OFFICE_LAT = Number(process.env.ATTENDANCE_OFFICE_LAT || "-6.95825392528478");
const ATTENDANCE_OFFICE_LON = Number(process.env.ATTENDANCE_OFFICE_LON || "110.40835301778183");
const ATTENDANCE_RADIUS_METERS = Math.max(1, Number(process.env.ATTENDANCE_RADIUS_METERS) || 50);

const LISTING_TIPE_CODE = {
  Gudang: "G",
  Tanah: "T",
  Rumah: "R",
  Ruko: "U",
  Kost: "K",
  Apartemen: "A",
  "Ruang Usaha": "S"
};

const SCORE_WEIGHTS = {
  listing: 50,
  konten: 50,
  posting: 1,
  survey: 50,
  closing: 1
};

// The month the app went into use: History starts here, there is nothing
// before it.
const APP_START_MONTH = "2026-09";

const MONTH_TARGETS = {
  listing: 4,
  posting: 300,
  closing: 1
};

const KONTEN_POSTING_TIERS = [
  { konten: 20, posting: 100 },
  { konten: 10, posting: 200 }
];

const TZ = process.env.TZ || "Asia/Jakarta";
const ROOT_FOLDER_ID = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || "";
// Private root for Form Listing uploads, kept outside the shared listing
// root. Each agent's folder under it is shared only with that agent's Data
// Agen emails; admin/adminkantor get the root itself unless turned off.
const FORM_LISTING_ROOT_FOLDER_ID = String(process.env.FORM_LISTING_ROOT_FOLDER_ID || "").trim();
const FORM_LISTING_SHARE_REVIEWERS = String(process.env.FORM_LISTING_SHARE_REVIEWERS || "on").trim().toLowerCase() !== "off";
const SHEETS_ID = process.env.GOOGLE_SHEETS_ID || "";
// getListings() serves its cache all day and only refreshes once wall-clock
// crosses this local time — writes (submit/sold/import) still invalidate it
// immediately regardless, this only governs the passive/idle refresh.
const CACHE_DAILY_RESET_HOUR = 17;
const CACHE_DAILY_RESET_MINUTE = 30;
const IMPORT_MAX_MS = Number(process.env.IMPORT_MAX_MS) || 45000;

// Text limits for agent/admin input. A typical listing narrative is a few
// thousand characters; 100,000 leaves a wide margin (Google Sheets itself
// stops at 50,000 characters per cell).
const TEXT_LIMITS = {
  narasi: 100000,
  note: 5000,
  judul: 200,
  fieldValue: 1000
};

// Days to keep short-lived rows in MySQL. The notification bell only shows
// the last 3 days; reminders are only checked for the current day.
const NOTIFICATION_RETENTION_DAYS = Math.max(4, Number(process.env.NOTIFICATION_RETENTION_DAYS) || 30);
const ACTIVITY_REMINDER_RETENTION_DAYS = Math.max(2, Number(process.env.ACTIVITY_REMINDER_RETENTION_DAYS) || 14);
// Notify the agent managers once a day when the database passes this size.
// Hostinger shared hosting limits each database to about 3 GB.
const DB_SIZE_ALERT_MB = Math.max(1, Number(process.env.DB_SIZE_ALERT_MB) || 1536);
// Agent codes allowed to open Kelola Agen.
const AGENT_MANAGER_CODES = String(process.env.AGENT_MANAGER_CODES || "HPSAM")
  .split(/[;,\s]+/).map((value) => value.trim().toUpperCase()).filter(Boolean);
// Agents who may fill in Closing besides admins.
const CLOSING_AGENT_CODES = String(process.env.CLOSING_AGENT_CODES || "HPHER")
  .split(/[;,\s]+/).map((value) => value.trim().toUpperCase()).filter(Boolean);
// Agent codes that see every menu and may do everything an admin or
// adminkantor can, whatever their status. Active only while FEATURE_NAV is
// preview or on, so deploying with FEATURE_NAV=off changes nothing.
const SUPER_CODES = String(process.env.SUPER_CODES || "HPSAM,HPELS")
  .split(/[;,\s]+/).map((value) => value.trim().toUpperCase()).filter(Boolean);
// Agent codes that see features still in preview. Defaults to SUPER_CODES.
const PREVIEW_CODES = String(process.env.PREVIEW_CODES || SUPER_CODES.join(","))
  .split(/[;,\s]+/).map((value) => value.trim().toUpperCase()).filter(Boolean);
// Feature switches: on (everyone), preview (PREVIEW_CODES only) or off
// (nobody). Every feature is released, so a switch that is not set is on;
// set it to off (or preview) and restart to roll a feature back.
function featureMode(name) {
  const value = String(process.env[name] || "on").trim().toLowerCase();
  return value === "off" || value === "preview" ? value : "on";
}
const FEATURES = {
  // Role menus, the bottom bar / sidebar navigation and per-role page access.
  nav: featureMode("FEATURE_NAV"),
  // Log Harian for adminkantor (replaces Aktivitas for them) and its summary
  // for super codes.
  adminLog: featureMode("FEATURE_ADMIN_LOG"),
  // Owner name and phone on Tambah Listing, and the Pemilik page.
  pemilik: featureMode("FEATURE_PEMILIK"),
  // The Leads page and its 08:00 follow-up reminder.
  leads: featureMode("FEATURE_LEADS"),
  // Jadwal Survey: survey appointments with push reminders (19:00 the
  // evening before, 07:00 on the day, 1 hour before).
  survey: featureMode("FEATURE_SURVEY"),
  // Jadwal Survey copied to each agent's own Google Calendar. Needs the
  // Calendar API and scope set up on the Sign-in with Google client first.
  surveyCalendar: featureMode("FEATURE_SURVEY_CALENDAR"),
  // Saran: a suggestion with up to 5 photos, for every role; super codes
  // read them all.
  saran: featureMode("FEATURE_SARAN"),
  // Kebutuhan Buyer: what a buyer is looking for; a push when a listing
  // (from any agent) starts to match it.
  buyer: featureMode("FEATURE_BUYER"),
  // Kalkulator KPR & Biaya Transaksi. Only calculates in the browser, so it
  // is the one feature here that also works without MySQL.
  kalkulator: featureMode("FEATURE_KALKULATOR"),
  // TERSEWA in place of SOLD on Sewa listings, with a reminder before the
  // lease ends. Off: those listings get the plain SOLD button back.
  tersewa: featureMode("FEATURE_TERSEWA"),
  // Pengumuman Kantor: written by super codes, read by everyone they pick.
  pengumuman: featureMode("FEATURE_PENGUMUMAN"),
  // Pengingat: what is still waiting for this agent, collected from the
  // other features, with a badge in the menu.
  pengingat: featureMode("FEATURE_PENGINGAT"),
  // Peta Listing: listings on a map, one point per area text.
  peta: featureMode("FEATURE_PETA"),
  // Dashboard Manajemen, super codes only.
  dashboard: featureMode("FEATURE_DASHBOARD"),
  // Permintaan vs stok on the Dashboard: Kebutuhan Buyer against the active
  // listings, per area. Counts only.
  permintaan: featureMode("FEATURE_PERMINTAAN"),
  // Ringkasan mingguan: last week's numbers on the Dashboard, and a push to
  // super codes every Monday morning.
  ringkasan: featureMode("FEATURE_RINGKASAN"),
  // Favorit: listings an agent keeps for themself, and compares.
  favorit: featureMode("FEATURE_FAVORIT"),
  // Pengaturan (super codes): score weights, monthly targets and the meeting
  // schedule. Off: the page is closed; what was saved stays in force.
  pengaturan: featureMode("FEATURE_PENGATURAN"),
  // Koreksi (super codes): correct an agent's Aktivitas or meeting
  // attendance, with a log of every change.
  koreksi: featureMode("FEATURE_KOREKSI"),
  // Target: each agent's own goal for the year against what was done, and the
  // "Lead baru" field on Aktivitas that feeds it.
  target: featureMode("FEATURE_TARGET"),
  // The transaction value on Closing. Its own switch: HPHER fills it in, and
  // must be able to while Target is still in preview.
  closingNilai: featureMode("FEATURE_CLOSING_NILAI"),
  // Coach AI: a chat that knows the agent's Target. Also needs an AI:
  // ANTHROPIC_API_KEY, or AI_BASE_URL, AI_MODEL and AI_API_KEY.
  coach: featureMode("FEATURE_COACH"),
  // Cari Listing: the AI fills in the filters from a pasted text. Needs the
  // same AI settings.
  filterAi: featureMode("FEATURE_FILTER_AI"),
  // The features below only work with Claude (ANTHROPIC_API_KEY): what they
  // send never goes to another provider.
  // Questions about the agent's own leads in Coach AI.
  tanyaLeads: featureMode("FEATURE_TANYA_LEADS"),
  // A pasted chat fills in the form of Leads or Jadwal Survey.
  catatAi: featureMode("FEATURE_CATAT_AI"),
  // Tambah Listing: free text becomes the office's narrative.
  rapikanListing: featureMode("FEATURE_RAPIKAN_LISTING"),
  // Review Revisi: does the narrative have everything that was asked for?
  cekRevisi: featureMode("FEATURE_CEK_REVISI"),
  // Dashboard: the month in a few sentences, for super codes.
  ringkasanAi: featureMode("FEATURE_RINGKASAN_AI")
};
const DATA_DIR = path.join(__dirname, "..", "data");
const IMPORT_STATE_FILE = path.join(DATA_DIR, "import-state.json");

module.exports = {
  SHEET_NAMES,
  PROPERTY_HEADERS,
  ACTIVITY_HEADERS,
  AGENT_HEADERS,
  LOG_SOLD_HEADERS,
  LOG_HOT_HEADERS,
  FORM_LISTING_HEADERS,
  REVISION_HEADERS,
  REVISABLE_FIELDS,
  PUSH_SUBSCRIPTION_HEADERS,
  NOTIFICATION_HEADERS,
  ACTIVITY_REMINDER_HEADERS,
  MEETING_ATTENDANCE_HEADERS,
  ATTENDANCE_POINTS,
  ATTENDANCE_OFFICE_IPS,
  ATTENDANCE_REQUIRE_OFFICE_IP,
  ATTENDANCE_OFFICE_LAT,
  ATTENDANCE_OFFICE_LON,
  ATTENDANCE_RADIUS_METERS,
  LISTING_TIPE_CODE,
  SCORE_WEIGHTS,
  MONTH_TARGETS,
  APP_START_MONTH,
  KONTEN_POSTING_TIERS,
  TZ,
  ROOT_FOLDER_ID,
  FORM_LISTING_ROOT_FOLDER_ID,
  FORM_LISTING_SHARE_REVIEWERS,
  SHEETS_ID,
  CACHE_DAILY_RESET_HOUR,
  CACHE_DAILY_RESET_MINUTE,
  IMPORT_MAX_MS,
  TEXT_LIMITS,
  NOTIFICATION_RETENTION_DAYS,
  ACTIVITY_REMINDER_RETENTION_DAYS,
  DB_SIZE_ALERT_MB,
  AGENT_MANAGER_CODES,
  CLOSING_AGENT_CODES,
  SUPER_CODES,
  PREVIEW_CODES,
  FEATURES,
  DATA_DIR,
  IMPORT_STATE_FILE
};
