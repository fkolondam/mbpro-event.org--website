-- Keep rejected proof bytes and Drive identity in a private audit archive.
CREATE TABLE registration_payment_proof_audit (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  registration_id TEXT NOT NULL REFERENCES registrations(id),
  proof_key TEXT NOT NULL UNIQUE,
  drive_file_id TEXT,
  folder_id TEXT,
  amount_idr INTEGER NOT NULL,
  previous_status TEXT NOT NULL,
  proof_submitted_at TEXT,
  reason TEXT NOT NULL,
  rejected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sheet_reset_at TEXT,
  deleted_at TEXT
);
CREATE TABLE registration_payment_notification_hold (
  registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- This trigger only allows rejection of an unverified current proof, with no
-- issued card, so a payment already confirmed by finance cannot be silently undone.
CREATE TRIGGER reject_unverified_proof
AFTER INSERT ON registration_payment_proof_audit
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM registration_payments p
 WHERE p.registration_id=NEW.registration_id AND p.proof_key=NEW.proof_key
 AND p.status='pending_payment_verification')
 OR EXISTS(SELECT 1 FROM registration_cards c WHERE c.registration_id=NEW.registration_id)
 THEN RAISE(ABORT,'proof no longer eligible for reset') END;
 DELETE FROM registration_drive_exports WHERE registration_id=NEW.registration_id AND attachment_type='payment' AND object_key=NEW.proof_key;
 DELETE FROM registration_payments WHERE registration_id=NEW.registration_id AND proof_key=NEW.proof_key;
 UPDATE registration_sheet_exports SET payment_exported=0 WHERE registration_seq=(SELECT seq FROM registrations WHERE id=NEW.registration_id);
 UPDATE registration_notification_outbox SET state=CASE WHEN state='draft_ready' THEN 'pending' WHEN state='pending' THEN 'pending' ELSE 'review' END,
 reason=CASE WHEN state='draft_ready' THEN 'invalid-proof-replace' WHEN state='pending' THEN 'invalid-proof-reset' ELSE 'invalid-proof-review' END,
 due_at=unixepoch(),lease_until=0 WHERE registration_id=NEW.registration_id AND notification_type='N01';
END;
CREATE TABLE registration_email_receipts (
 job_id TEXT PRIMARY KEY REFERENCES registration_notification_outbox(job_id) ON DELETE CASCADE,
 sent_at TEXT NOT NULL,
 provider_message_id TEXT NOT NULL UNIQUE,
 recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE registration_sheet_notification_layout (
 destination TEXT PRIMARY KEY,
 status_column TEXT NOT NULL,
 validity_column TEXT NOT NULL,
 waiver TEXT,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
