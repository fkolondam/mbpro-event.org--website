CREATE TABLE IF NOT EXISTS registration_payments (
  registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
  amount_idr INTEGER NOT NULL CHECK (amount_idr > 0),
  proof_key TEXT NOT NULL,
  status_token_hash TEXT NOT NULL UNIQUE,
  last_checked_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending_payment_verification'
    CHECK (status IN ('pending_payment_verification', 'paid')),
  paid_at TEXT
);
