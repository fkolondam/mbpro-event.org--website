CREATE TABLE IF NOT EXISTS registration_sessions (
  registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
  token_hash TEXT NOT NULL UNIQUE,
  transfer_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

ALTER TABLE registration_payments ADD COLUMN bank_account_holder TEXT;
ALTER TABLE registration_sheet_exports ADD COLUMN payment_exported INTEGER NOT NULL DEFAULT 0;
ALTER TABLE registration_sheet_rows ADD COLUMN export_lease_until INTEGER NOT NULL DEFAULT 0;

UPDATE registration_sheet_exports SET payment_exported = 1
WHERE registration_seq IN (
  SELECT r.seq FROM registrations r JOIN registration_payments p ON r.id = p.registration_id
);

CREATE TRIGGER IF NOT EXISTS registration_payment_enqueue_drive
AFTER INSERT ON registration_payments
WHEN NEW.bank_account_holder IS NOT NULL
BEGIN
  INSERT INTO registration_drive_exports (registration_id, attachment_type, object_key)
  VALUES (NEW.registration_id, 'payment', NEW.proof_key);
END;
