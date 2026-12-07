CREATE TABLE IF NOT EXISTS registration_number_reservations (
  kind TEXT NOT NULL CHECK (kind IN ('peserta', 'tenant')),
  number INTEGER NOT NULL CHECK (number BETWEEN 1 AND 99999),
  request_key TEXT NOT NULL UNIQUE,
  nik_fingerprint TEXT NOT NULL,
  PRIMARY KEY (kind, number)
);
