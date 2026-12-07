CREATE TABLE registration_drive_attachments (
  registration_id TEXT NOT NULL REFERENCES registrations(id),
  attachment_type TEXT NOT NULL DEFAULT 'ktp' CHECK (attachment_type IN ('ktp', 'payment', 'other')),
  object_key TEXT,
  drive_file_id TEXT UNIQUE,
  folder_id TEXT,
  exported_at TEXT,
  cleanup_attempted_at TEXT,
  deleted_at TEXT,
  PRIMARY KEY (registration_id, attachment_type),
  CHECK (attachment_type = 'ktp' OR object_key IS NOT NULL)
);

INSERT INTO registration_drive_attachments
  (registration_id, drive_file_id, folder_id, exported_at, cleanup_attempted_at, deleted_at)
SELECT registration_id, drive_file_id, folder_id, exported_at, cleanup_attempted_at, deleted_at
FROM registration_drive_exports;

DROP TABLE registration_drive_exports;
ALTER TABLE registration_drive_attachments RENAME TO registration_drive_exports;
