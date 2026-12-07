CREATE TABLE IF NOT EXISTS registration_sheet_rows (
  destination TEXT NOT NULL,
  registration_seq INTEGER NOT NULL REFERENCES registrations(seq),
  sheet_row INTEGER NOT NULL CHECK (sheet_row >= 2),
  PRIMARY KEY (destination, registration_seq),
  UNIQUE (destination, sheet_row)
);
