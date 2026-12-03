-- Data Properti moved from Google Sheets (LISTING_STORAGE=mysql).
-- One row per listing. `cells` is a JSON array of the sheet's columns in
-- order (file_id ... last_updated), so numbers stay numbers exactly as the
-- sheet held them. The Data Properti sheet is rewritten from this table as a
-- backup copy. Photos stay in Google Drive; only their Drive IDs are here.
-- updated_at is UTC.

CREATE TABLE IF NOT EXISTS hepi_listings (
  file_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  row_order INT UNSIGNED NOT NULL,
  cells MEDIUMTEXT NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (file_id),
  KEY ix_hepi_listings_order (row_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
