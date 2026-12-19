-- Additive only. Existing payments retain NULL proof timestamps (no invented history).
ALTER TABLE registration_payments ADD COLUMN proof_submitted_at TEXT;
CREATE TRIGGER registration_proof_timestamp AFTER INSERT ON registration_payments
WHEN NEW.proof_submitted_at IS NULL BEGIN
  UPDATE registration_payments SET proof_submitted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE registration_id=NEW.registration_id;
END;
CREATE TABLE registration_recovery_tokens (
  token_hash TEXT PRIMARY KEY,
  registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  registration_seq INTEGER NOT NULL REFERENCES registrations(seq) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX recovery_registration_idx ON registration_recovery_tokens(registration_id);
CREATE TABLE registration_notification_outbox (
  job_id TEXT PRIMARY KEY,
  registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  registration_seq INTEGER NOT NULL REFERENCES registrations(seq) ON DELETE CASCADE,
  notification_type TEXT NOT NULL CHECK(notification_type IN ('N01','N02','N03','N04')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','preparing','dispatching','draft_ready','cancelled','review','failed')),
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  draft_id TEXT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  draft_created_at TEXT,
  UNIQUE(registration_seq,notification_type)
);
CREATE INDEX notification_due_idx ON registration_notification_outbox(state,due_at);
CREATE TABLE registration_notification_budget (
  utc_day TEXT PRIMARY KEY,
  reserved INTEGER NOT NULL CHECK(reserved>=0)
);
