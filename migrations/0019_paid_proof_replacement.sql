-- A staff-confirmed replacement preserves payment status, identifiers and issued documents.
CREATE TABLE registration_paid_proof_replacements (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 registration_id TEXT NOT NULL REFERENCES registrations(id),
 old_key TEXT NOT NULL UNIQUE,
 new_key TEXT NOT NULL UNIQUE,
 old_drive_id TEXT NOT NULL,
 old_folder_id TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 sheet_updated_at TEXT,
 completed_at TEXT
);
CREATE TRIGGER replace_confirmed_payment_proof AFTER INSERT ON registration_paid_proof_replacements
BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM registration_payments p JOIN registration_drive_exports d ON d.registration_id=p.registration_id AND d.attachment_type='payment'
 WHERE p.registration_id=NEW.registration_id AND p.status='paid' AND p.proof_key=NEW.old_key
 AND d.object_key=NEW.old_key AND d.drive_file_id=NEW.old_drive_id AND d.folder_id=NEW.old_folder_id AND d.exported_at IS NOT NULL
 ) OR NEW.old_key=NEW.new_key THEN RAISE(ABORT,'payment proof identity mismatch') END;
 UPDATE registration_payments SET proof_key=NEW.new_key WHERE registration_id=NEW.registration_id;
 UPDATE registration_drive_exports SET object_key=NEW.new_key,drive_file_id=NULL,folder_id=NULL,exported_at=NULL,cleanup_attempted_at=NULL,deleted_at=NULL WHERE registration_id=NEW.registration_id AND attachment_type='payment';
END;
