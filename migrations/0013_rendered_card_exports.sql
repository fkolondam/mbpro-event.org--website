-- Keep the existing attachment identities and export state.
CREATE TABLE registration_drive_attachments (
  registration_id TEXT NOT NULL REFERENCES registrations(id),
  attachment_type TEXT NOT NULL DEFAULT 'ktp' CHECK (attachment_type IN ('ktp', 'payment', 'other', 'card', 'voucher')),
  object_key TEXT,
  drive_file_id TEXT UNIQUE,
  folder_id TEXT,
  exported_at TEXT,
  cleanup_attempted_at TEXT,
  deleted_at TEXT,
  PRIMARY KEY (registration_id, attachment_type),
  CHECK (attachment_type = 'ktp' OR object_key IS NOT NULL)
);
INSERT INTO registration_drive_attachments SELECT * FROM registration_drive_exports;
DROP TRIGGER registration_payment_enqueue_drive;
DROP TABLE registration_drive_exports;
ALTER TABLE registration_drive_attachments RENAME TO registration_drive_exports;
CREATE TRIGGER registration_payment_enqueue_drive
AFTER INSERT ON registration_payments
WHEN NEW.bank_account_holder IS NOT NULL
BEGIN
  INSERT INTO registration_drive_exports (registration_id, attachment_type, object_key)
  VALUES (NEW.registration_id, 'payment', NEW.proof_key);
END;

ALTER TABLE registration_sheet_exports ADD COLUMN cards_exported INTEGER NOT NULL DEFAULT 0;
