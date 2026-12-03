-- App data moved from Google Sheets: Data Agen, Form Listing Queue,
-- Revisi Listing, Notifications, Push Subscriptions, Activity Reminders.
-- Photos and documents stay in Google Drive; these tables keep only Drive IDs.
-- All *_at columns are UTC.

CREATE TABLE IF NOT EXISTS hepi_agents (
  agent_code VARCHAR(32) NOT NULL,
  agent_name VARCHAR(160) NOT NULL DEFAULT '',
  status VARCHAR(32) NOT NULL DEFAULT '',
  phone VARCHAR(32) NOT NULL DEFAULT '',
  active TINYINT(1) NOT NULL DEFAULT 1,
  emails VARCHAR(1000) NOT NULL DEFAULT '',
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (agent_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_agent_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  changed_at DATETIME(3) NOT NULL,
  actor_code VARCHAR(32) NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  action VARCHAR(16) NOT NULL,
  changes TEXT NOT NULL,
  PRIMARY KEY (id),
  KEY ix_hepi_agent_audit_agent (agent_code, changed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_form_listings (
  file_id VARCHAR(128) NOT NULL,
  tanggal DATE NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  agent_name VARCHAR(160) NOT NULL DEFAULT '',
  form_file_id VARCHAR(128) NOT NULL DEFAULT '',
  form_file_name VARCHAR(255) NOT NULL DEFAULT '',
  form_mime VARCHAR(100) NOT NULL DEFAULT '',
  property_file_id VARCHAR(128) NOT NULL DEFAULT '',
  narasi MEDIUMTEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  feedback TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  folder_link VARCHAR(512) NOT NULL DEFAULT '',
  judul VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (file_id),
  KEY ix_hepi_form_status_created (status, created_at),
  KEY ix_hepi_form_agent_created (agent_code, created_at),
  KEY ix_hepi_form_form_file (form_file_id),
  KEY ix_hepi_form_property_file (property_file_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hepi_listing_revisions (
  revision_id VARCHAR(64) NOT NULL,
  file_id VARCHAR(128) NOT NULL,
  nama_listing VARCHAR(512) NOT NULL DEFAULT '',
  agent_code VARCHAR(32) NOT NULL,
  agent_name VARCHAR(160) NOT NULL DEFAULT '',
  perubahan MEDIUMTEXT NOT NULL,
  foto_baru_id VARCHAR(128) NOT NULL DEFAULT '',
  catatan TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  feedback TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  narasi MEDIUMTEXT NOT NULL,
  PRIMARY KEY (revision_id),
  KEY ix_hepi_revision_status_created (status, created_at),
  KEY ix_hepi_revision_agent_created (agent_code, created_at),
  KEY ix_hepi_revision_file (file_id),
  KEY ix_hepi_revision_updated (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Deleted automatically after NOTIFICATION_RETENTION_DAYS (default 30).
CREATE TABLE IF NOT EXISTS hepi_notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  notification_id VARCHAR(48) NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  title VARCHAR(200) NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  url VARCHAR(500) NOT NULL DEFAULT '/',
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hepi_notification_id (notification_id),
  KEY ix_hepi_notification_agent_created (agent_code, created_at),
  KEY ix_hepi_notification_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per browser/device. Rows for inactive agents and expired
-- endpoints are removed automatically.
CREATE TABLE IF NOT EXISTS hepi_push_subscriptions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  endpoint_hash CHAR(64) NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh VARCHAR(255) NOT NULL DEFAULT '',
  auth VARCHAR(255) NOT NULL DEFAULT '',
  user_agent VARCHAR(512) NOT NULL DEFAULT '',
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hepi_push_endpoint (endpoint_hash),
  KEY ix_hepi_push_agent (agent_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Deleted automatically after ACTIVITY_REMINDER_RETENTION_DAYS (default 14).
CREATE TABLE IF NOT EXISTS hepi_activity_reminders (
  reminder_date DATE NOT NULL,
  agent_code VARCHAR(32) NOT NULL,
  sent_at DATETIME(3) NOT NULL,
  PRIMARY KEY (reminder_date, agent_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The three tables below are also created by the app at startup when
-- missing (lib/supportDb.js), so an existing database needs no manual step.

-- Listings taken down by the office; the Drive import never adds them back.
CREATE TABLE IF NOT EXISTS hepi_listing_takedowns (
  file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  file_name VARCHAR(512) NOT NULL DEFAULT '',
  taken_down_by VARCHAR(32) NOT NULL DEFAULT '',
  taken_down_at DATETIME(3) NOT NULL,
  PRIMARY KEY (file_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- "This daily job already ran today", shared by every app process.
-- Deleted after 60 days.
CREATE TABLE IF NOT EXISTS hepi_job_runs (
  job VARCHAR(64) CHARACTER SET ascii NOT NULL,
  run_key VARCHAR(64) CHARACTER SET ascii NOT NULL,
  claimed_at DATETIME(3) NOT NULL,
  PRIMARY KEY (job, run_key),
  KEY ix_hepi_job_runs_claimed (claimed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One answer per client request ID, so a retry after a timeout does not
-- save twice. Deleted after 3 days.
CREATE TABLE IF NOT EXISTS hepi_request_keys (
  request_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  agent_code VARCHAR(32) NOT NULL DEFAULT '',
  status VARCHAR(16) CHARACTER SET ascii NOT NULL,
  result MEDIUMTEXT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (request_key),
  KEY ix_hepi_request_keys_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
