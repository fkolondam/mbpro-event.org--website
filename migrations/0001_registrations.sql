CREATE TABLE IF NOT EXISTS registrations (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('peserta', 'tenant')),
  id TEXT NOT NULL UNIQUE,
  nik_fingerprint TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  document_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_review','approved','rejected','cancelled')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (event, kind, nik_fingerprint)
);
CREATE TABLE IF NOT EXISTS registration_settings (
  event TEXT PRIMARY KEY,
  participant_capacity INTEGER CHECK (participant_capacity > 0),
  tenant_capacity INTEGER CHECK (tenant_capacity > 0),
  participant_fee_idr INTEGER CHECK (participant_fee_idr >= 0)
);
INSERT OR IGNORE INTO registration_settings (event) VALUES ('fespang-2026');
CREATE TABLE IF NOT EXISTS registration_sheet_exports (
  registration_seq INTEGER NOT NULL REFERENCES registrations(seq),
  destination TEXT NOT NULL,
  exported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (registration_seq, destination)
);
