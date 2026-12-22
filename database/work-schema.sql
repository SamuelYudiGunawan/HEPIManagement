-- Log Harian, Pemilik and Leads (lib/extraDb.js creates these at startup;
-- import this file by hand only if the app's database user may not create
-- tables). All *_at columns are UTC; log_date and next_followup are WIB dates.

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

CREATE TABLE IF NOT EXISTS hepi_listing_owners (
  ref_type VARCHAR(8) CHARACTER SET ascii NOT NULL,
  ref_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  owner_name VARCHAR(160) NOT NULL DEFAULT '',
  owner_hp VARCHAR(32) NOT NULL DEFAULT '',
  updated_by VARCHAR(32) NOT NULL DEFAULT '',
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (ref_type, ref_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
