CREATE TABLE IF NOT EXISTS registration_drive_exports (
  registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
  drive_file_id TEXT UNIQUE,
  folder_id TEXT,
  exported_at TEXT
);
