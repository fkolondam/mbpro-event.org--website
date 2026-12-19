-- No production inventory is allocated by this migration.
CREATE TABLE IF NOT EXISTS participant_batch_vouchers (
  voucher_number TEXT PRIMARY KEY CHECK (voucher_number GLOB 'FSP-V-P-A[0-9][0-9][0-9][0-9][0-9]' AND voucher_number <> 'FSP-V-P-A00000'),
  qr_token TEXT NOT NULL UNIQUE DEFAULT ('FSP26-P-' || lower(hex(randomblob(16)))) CHECK (length(qr_token)=40 AND substr(qr_token,1,8)='FSP26-P-' AND substr(qr_token,9) NOT GLOB '*[^a-f0-9]*'),
  claim_key TEXT NOT NULL DEFAULT (lower(hex(randomblob(32)))),
  registration_id TEXT UNIQUE REFERENCES registrations(id)
);
CREATE VIEW IF NOT EXISTS registration_batch_vouchers AS
 SELECT 'tenant' AS kind,voucher_number,qr_token,claim_key,registration_id FROM tenant_batch_vouchers
 UNION ALL
 SELECT 'peserta' AS kind,voucher_number,qr_token,claim_key,registration_id FROM participant_batch_vouchers;
CREATE TRIGGER IF NOT EXISTS claim_participant_batch_voucher
AFTER INSERT ON registrations
WHEN NEW.kind='peserta' AND json_extract(NEW.payload_json,'$.batchVoucherNumber') IS NOT NULL
BEGIN
 UPDATE participant_batch_vouchers SET registration_id=NEW.id
 WHERE voucher_number=json_extract(NEW.payload_json,'$.batchVoucherNumber') AND registration_id IS NULL;
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'participant voucher unavailable') END;
END;
-- A claimed voucher cannot be transferred or released by later edits.
CREATE TRIGGER IF NOT EXISTS preserve_participant_batch_claim
BEFORE UPDATE OF registration_id ON participant_batch_vouchers
WHEN OLD.registration_id IS NOT NULL AND NEW.registration_id IS NOT OLD.registration_id
BEGIN SELECT RAISE(ABORT,'participant voucher already claimed'); END;
CREATE TRIGGER IF NOT EXISTS participant_voucher_lane
BEFORE UPDATE OF registration_id ON participant_batch_vouchers
WHEN NEW.registration_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM registrations WHERE id=NEW.registration_id AND kind='peserta')
BEGIN SELECT RAISE(ABORT,'participant voucher wrong lane'); END;
DROP TRIGGER issue_registration_cards;
CREATE TRIGGER issue_registration_cards
AFTER UPDATE OF status ON registration_payments
WHEN NEW.status='paid' AND OLD.status<>'paid'
BEGIN
 INSERT OR IGNORE INTO registration_cards (registration_id,voucher_code,event_date)
 VALUES (NEW.registration_id,COALESCE(
  (SELECT qr_token FROM registration_batch_vouchers WHERE registration_id=NEW.registration_id),
  'FSP26-V-' || lower(hex(randomblob(16)))
 ),'2026-12-27');
END;
