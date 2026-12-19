CREATE TABLE IF NOT EXISTS registration_sheet_mutex (
  id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS registration_sheet_maintenance (
  name TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('requested','deleting','complete','blocked')),
  snapshot_json TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reason TEXT
);
CREATE TABLE IF NOT EXISTS registration_email_delivery (
  job_id TEXT PRIMARY KEY REFERENCES registration_email_receipts(job_id) ON DELETE CASCADE,
  recipient TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','delivered','bounce','failed')),
  source TEXT NOT NULL, checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason TEXT, next_check INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS registration_email_recipient_history (
  job_id TEXT PRIMARY KEY REFERENCES registration_email_receipts(job_id) ON DELETE CASCADE,
  recipient TEXT NOT NULL
);
-- Explicitly snapshot already-complete registrations, never guess from registration creation date.
CREATE TABLE IF NOT EXISTS registration_notification_direct_n04 (
  registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
  selected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
