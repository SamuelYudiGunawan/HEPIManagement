-- Log Harian, Pemilik, Leads, Jadwal Survey, Kebutuhan Buyer, Saran, Tersewa,
-- Pengumuman, Peta and account settings (lib/extraDb.js creates these at
-- startup; import this file by hand only if the app's database user may not
-- create tables). All *_at columns are UTC; log_date, next_followup,
-- survey_date, survey_time, start_date, end_date and sampai are WIB.

CREATE TABLE IF NOT EXISTS hepi_admin_daily_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  log_date DATE NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  agent_name VARCHAR(160) NOT NULL DEFAULT '',
  jam_masuk CHAR(5) NOT NULL,
  jam_keluar CHAR(5) NOT NULL,
  aktivitas TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY ux_hepi_admin_daily_log_day (log_date, agent_code),
  KEY ix_hepi_admin_daily_log_agent (agent_code, log_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- komisi was added later. For a table made before it:
--   ALTER TABLE hepi_listing_owners ADD COLUMN komisi VARCHAR(60) NULL;
CREATE TABLE IF NOT EXISTS hepi_listing_owners (
  ref_type VARCHAR(8) CHARACTER SET ascii NOT NULL,
  ref_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  owner_name VARCHAR(160) NOT NULL DEFAULT '',
  owner_hp VARCHAR(32) NOT NULL DEFAULT '',
  updated_by VARCHAR(32) NOT NULL DEFAULT '',
  updated_at DATETIME(3) NOT NULL,
  komisi VARCHAR(60) NULL,
  PRIMARY KEY (ref_type, ref_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- alasan_batal was added later. For a table made before it:
--   ALTER TABLE hepi_leads ADD COLUMN alasan_batal VARCHAR(255) NULL;
--   ALTER TABLE hepi_leads ADD COLUMN kamar_mandi VARCHAR(8) NULL,
--     ADD COLUMN lt_min INT UNSIGNED NULL, ADD COLUMN furnished VARCHAR(16) NULL,
--     ADD COLUMN kriteria VARCHAR(1000) NULL;
CREATE TABLE IF NOT EXISTS hepi_leads (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  agent_code VARCHAR(32) NOT NULL,
  nama VARCHAR(160) NOT NULL,
  hp VARCHAR(32) NOT NULL DEFAULT '',
  sumber VARCHAR(64) NOT NULL DEFAULT '',
  kebutuhan VARCHAR(8) NOT NULL DEFAULT '',
  tipe VARCHAR(64) NOT NULL DEFAULT '',
  area VARCHAR(160) NOT NULL DEFAULT '',
  budget_min BIGINT UNSIGNED NULL,
  budget_max BIGINT UNSIGNED NULL,
  kamar_tidur VARCHAR(8) NOT NULL DEFAULT '',
  catatan TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'baru',
  is_hot TINYINT(1) NOT NULL DEFAULT 0,
  next_followup DATE NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  alasan_batal VARCHAR(255) NULL,
  kamar_mandi VARCHAR(8) NULL,
  lt_min INT UNSIGNED NULL,
  furnished VARCHAR(16) NULL,
  kriteria VARCHAR(1000) NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_leads_agent (agent_code, updated_at),
  KEY ix_hepi_leads_followup (next_followup, agent_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_lead_notes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  lead_id BIGINT UNSIGNED NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  kind VARCHAR(16) NOT NULL DEFAULT 'note',
  note TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_lead_notes_lead (lead_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_lead_listings (
  lead_id BIGINT UNSIGNED NOT NULL,
  file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (lead_id, file_id),
  KEY ix_hepi_lead_listings_file (file_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_agent_prefs (
  agent_code VARCHAR(32) NOT NULL,
  contact_template TEXT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (agent_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- hasil (tertarik, nego, tidakcocok) and hasil_catatan were added later. For a
-- table made before them:
--   ALTER TABLE hepi_surveys ADD COLUMN hasil VARCHAR(16) NULL,
--     ADD COLUMN hasil_catatan VARCHAR(1000) NULL;
CREATE TABLE IF NOT EXISTS hepi_surveys (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  agent_code VARCHAR(32) NOT NULL,
  lead_id BIGINT UNSIGNED NULL,
  klien_nama VARCHAR(160) NOT NULL DEFAULT '',
  klien_hp VARCHAR(32) NOT NULL DEFAULT '',
  survey_date DATE NOT NULL,
  survey_time CHAR(5) NOT NULL,
  durasi SMALLINT UNSIGNED NOT NULL DEFAULT 60,
  file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
  lokasi VARCHAR(255) NOT NULL DEFAULT '',
  catatan TEXT NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'terjadwal',
  gcal_event_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
  gcal_state VARCHAR(12) NOT NULL DEFAULT '',
  gcal_error VARCHAR(255) NOT NULL DEFAULT '',
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  hasil VARCHAR(16) NULL,
  hasil_catatan VARCHAR(1000) NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_surveys_agent (agent_code, survey_date),
  KEY ix_hepi_surveys_day (survey_date, status),
  KEY ix_hepi_surveys_lead (lead_id),
  KEY ix_hepi_surveys_gcal (gcal_state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Google Calendar connections. Not in backups: refresh_token is a sign-in
-- token (encrypted with a key derived from SESSION_SECRET).
CREATE TABLE IF NOT EXISTS hepi_calendar_links (
  agent_code VARCHAR(32) NOT NULL,
  google_email VARCHAR(255) NOT NULL DEFAULT '',
  refresh_token TEXT NULL,
  calendar_id VARCHAR(255) NOT NULL DEFAULT '',
  status VARCHAR(12) NOT NULL DEFAULT 'off',
  last_error VARCHAR(255) NOT NULL DEFAULT '',
  connected_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (agent_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Saran sent from the menu. The photos are in Drive (folder_id, under
-- GOOGLE_DRIVE_ROOT_FOLDER_ID / SARAN); photo_ids is a JSON list of file IDs.
-- status (dibaca, dikerjakan, selesai, ditolak; NULL = baru), balasan,
-- handled_by and handled_at were added later. For a table made before them:
--   ALTER TABLE hepi_saran ADD COLUMN status VARCHAR(12) NULL,
--     ADD COLUMN balasan VARCHAR(1000) NULL,
--     ADD COLUMN handled_by VARCHAR(32) NULL,
--     ADD COLUMN handled_at DATETIME(3) NULL;
CREATE TABLE IF NOT EXISTS hepi_saran (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  agent_code VARCHAR(32) NOT NULL,
  agent_name VARCHAR(160) NOT NULL DEFAULT '',
  isi TEXT NOT NULL,
  folder_id VARCHAR(128) NOT NULL DEFAULT '',
  photo_ids TEXT NULL,
  created_at DATETIME(3) NOT NULL,
  status VARCHAR(12) NULL,
  balasan VARCHAR(1000) NULL,
  handled_by VARCHAR(32) NULL,
  handled_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_saran_agent (agent_code, created_at),
  KEY idx_saran_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Kebutuhan Buyer (FEATURE_BUYER): what a buyer is looking for, and the
-- listings already known to match it (new ones bring a push).
CREATE TABLE IF NOT EXISTS hepi_buyer_needs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  agent_code VARCHAR(32) NOT NULL,
  lead_id BIGINT UNSIGNED NULL,
  nama VARCHAR(160) NOT NULL DEFAULT '',
  kategori VARCHAR(8) NOT NULL DEFAULT '',
  tipe VARCHAR(255) NOT NULL DEFAULT '',
  area VARCHAR(255) NOT NULL DEFAULT '',
  harga_min BIGINT UNSIGNED NULL,
  harga_max BIGINT UNSIGNED NULL,
  lt_min INT UNSIGNED NULL,
  lb_min INT UNSIGNED NULL,
  kt_min SMALLINT UNSIGNED NULL,
  km_min SMALLINT UNSIGNED NULL,
  hadap VARCHAR(160) NOT NULL DEFAULT '',
  furnished VARCHAR(16) NOT NULL DEFAULT '',
  catatan TEXT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'aktif',
  expires_at DATETIME(3) NOT NULL,
  baseline_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_buyer_needs_agent (agent_code, status, updated_at),
  KEY ix_hepi_buyer_needs_active (status, expires_at),
  KEY ix_hepi_buyer_needs_lead (lead_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_buyer_matches (
  need_id BIGINT UNSIGNED NOT NULL,
  file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind VARCHAR(8) NOT NULL DEFAULT 'awal',
  matched_at DATETIME(3) NOT NULL,
  seen TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (need_id, file_id),
  KEY ix_hepi_buyer_matches_unseen (need_id, seen)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- TERSEWA (FEATURE_TERSEWA): who rented out a Sewa listing and, when a
-- reminder is wanted, its lease. The listing itself carries the same flag as
-- SOLD. sent_*: which reminders have gone out (3, 2 and 1 months before the
-- end, and on the last day). lead_id: the marking agent's own lead who rents
-- it. A table from before lead_id and keterangan gets them at startup; by hand:
--   ALTER TABLE hepi_rentals ADD COLUMN lead_id BIGINT UNSIGNED NULL,
--     ADD COLUMN keterangan VARCHAR(1000) NULL;
CREATE TABLE IF NOT EXISTS hepi_rentals (
  file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  marked_by VARCHAR(32) NOT NULL,
  rented_by VARCHAR(8) NOT NULL DEFAULT 'saya',
  remind TINYINT(1) NOT NULL DEFAULT 0,
  start_date DATE NULL,
  months SMALLINT UNSIGNED NULL,
  end_date DATE NULL,
  sent_3m TINYINT(1) NOT NULL DEFAULT 0,
  sent_2m TINYINT(1) NOT NULL DEFAULT 0,
  sent_1m TINYINT(1) NOT NULL DEFAULT 0,
  sent_end TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  lead_id BIGINT UNSIGNED NULL,
  keterangan VARCHAR(1000) NULL,
  PRIMARY KEY (file_id),
  KEY ix_hepi_rentals_end (remind, end_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Pengumuman Kantor (FEATURE_PENGUMUMAN). targets: the roles it is for,
-- "agent,admin,adminkantor". The photos are in Drive (folder_id, under
-- GOOGLE_DRIVE_ROOT_FOLDER_ID / PENGUMUMAN).
CREATE TABLE IF NOT EXISTS hepi_announcements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  agent_code VARCHAR(32) NOT NULL,
  agent_name VARCHAR(160) NOT NULL DEFAULT '',
  judul VARCHAR(160) NOT NULL,
  isi TEXT NOT NULL,
  penting TINYINT(1) NOT NULL DEFAULT 0,
  sematkan TINYINT(1) NOT NULL DEFAULT 0,
  sampai DATE NULL,
  targets VARCHAR(64) CHARACTER SET ascii NOT NULL,
  folder_id VARCHAR(128) NOT NULL DEFAULT '',
  photo_ids TEXT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_announcements_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_announcement_reads (
  announcement_id BIGINT UNSIGNED NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  read_at DATETIME(3) NOT NULL,
  PRIMARY KEY (announcement_id, agent_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Peta Listing (FEATURE_PETA): the point on the map of every area text.
-- source: auto (OpenStreetMap, or an area with the same name), manual (placed
-- by HPSAM / HPELS) or notfound (lat and lon empty).
CREATE TABLE IF NOT EXISTS hepi_area_geo (
  area_key VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  area_text VARCHAR(255) NOT NULL,
  lat DOUBLE NULL,
  lon DOUBLE NULL,
  source VARCHAR(8) CHARACTER SET ascii NOT NULL,
  tries SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (area_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Favorit (FEATURE_FAVORIT): listings an agent keeps for themself.
CREATE TABLE IF NOT EXISTS hepi_favorites (
  agent_code VARCHAR(32) NOT NULL,
  file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (agent_code, file_id),
  KEY ix_hepi_favorites_file (file_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Pengaturan (FEATURE_PENGATURAN). name: "skor:2027-01" (score weights and
-- targets from that month on) or "meeting" (the schedule); value is JSON.
CREATE TABLE IF NOT EXISTS hepi_settings (
  name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  value TEXT NOT NULL,
  updated_by VARCHAR(32) NOT NULL DEFAULT '',
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Koreksi (FEATURE_KOREKSI): izin and sakit for a meeting, and a log of what
-- was changed, by whom and why.
CREATE TABLE IF NOT EXISTS hepi_meeting_absences (
  absence_date DATE NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  agent_name VARCHAR(160) NOT NULL DEFAULT '',
  jenis VARCHAR(8) CHARACTER SET ascii NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (absence_date, agent_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_activity_corrections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  jenis VARCHAR(12) CHARACTER SET ascii NOT NULL,
  tanggal DATE NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  agent_name VARCHAR(160) NOT NULL DEFAULT '',
  sebelum VARCHAR(255) NOT NULL DEFAULT '',
  sesudah VARCHAR(255) NOT NULL DEFAULT '',
  alasan VARCHAR(255) NOT NULL DEFAULT '',
  corrected_by VARCHAR(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_activity_corrections_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Target: an agent's year. total is fixed once locked_at is set; HPSAM or
-- HPELS can clear it after a typing mistake. profil: the answers (JSON) the
-- other targets were worked out from.
CREATE TABLE IF NOT EXISTS hepi_goals (
  agent_code VARCHAR(32) NOT NULL,
  tahun SMALLINT UNSIGNED NOT NULL,
  total BIGINT UNSIGNED NOT NULL,
  mulai TINYINT UNSIGNED NOT NULL DEFAULT 1,
  locked_at DATETIME(3) NULL,
  unlocked_by VARCHAR(32) NULL,
  unlocked_at DATETIME(3) NULL,
  profil TEXT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (agent_code, tahun)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The months of a Target year. nilai adds up to hepi_goals.total.
CREATE TABLE IF NOT EXISTS hepi_goal_months (
  agent_code VARCHAR(32) NOT NULL,
  tahun SMALLINT UNSIGNED NOT NULL,
  bulan TINYINT UNSIGNED NOT NULL,
  nilai BIGINT UNSIGNED NOT NULL DEFAULT 0,
  lead_target INT UNSIGNED NULL,
  survey_target INT UNSIGNED NULL,
  listing_target INT UNSIGNED NULL,
  closing_target INT UNSIGNED NULL,
  PRIMARY KEY (agent_code, tahun, bulan)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What Aktivitas asks for besides the columns of hepi_daily_activity. Kept
-- apart so the scores and the older imports never see it.
CREATE TABLE IF NOT EXISTS hepi_activity_extra (
  activity_date DATE NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  lead_count INT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (activity_date, agent_code),
  KEY ix_hepi_activity_extra_agent (agent_code, activity_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The transaction value of a closing, one row each. How many closings there
-- were stays closing_count in hepi_daily_activity (the scores use it).
CREATE TABLE IF NOT EXISTS hepi_closing_values (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  closing_date DATE NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  nilai BIGINT UNSIGNED NOT NULL,
  kategori VARCHAR(8) CHARACTER SET ascii NOT NULL,
  created_by VARCHAR(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_by VARCHAR(32) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_closing_values_agent (agent_code, closing_date),
  KEY ix_hepi_closing_values_day (closing_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Coach AI: an agent's own chat, with client names and numbers already taken
-- out. Not in backups: it is private and can be deleted by the agent.
CREATE TABLE IF NOT EXISTS hepi_coach_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  agent_code VARCHAR(32) NOT NULL,
  role VARCHAR(12) CHARACTER SET ascii NOT NULL,
  isi TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  dari_leads TINYINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_coach_messages_agent (agent_code, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Per (WIB) day, agent and AI feature: answers given, how many of those by a
-- spare provider (cadangan), how many failed on a balance, quota or rate limit
-- (gagal), the tokens, and the estimated cost in millionths of a dollar.
CREATE TABLE IF NOT EXISTS hepi_ai_usage (
  usage_date DATE NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  fitur VARCHAR(16) CHARACTER SET ascii NOT NULL,
  jumlah INT UNSIGNED NOT NULL DEFAULT 0,
  cadangan INT UNSIGNED NOT NULL DEFAULT 0,
  gagal INT UNSIGNED NOT NULL DEFAULT 0,
  token_masuk BIGINT UNSIGNED NOT NULL DEFAULT 0,
  token_keluar BIGINT UNSIGNED NOT NULL DEFAULT 0,
  biaya BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (usage_date, agent_code, fitur)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
