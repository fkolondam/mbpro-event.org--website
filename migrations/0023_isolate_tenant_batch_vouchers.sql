-- No existing rows or QR identifiers are modified. Retain historical inventory.
DROP TRIGGER IF EXISTS claim_participant_batch_voucher;
CREATE TRIGGER claim_participant_batch_voucher
BEFORE INSERT ON registrations
WHEN NEW.kind='peserta' AND json_extract(NEW.payload_json,'$.batchVoucherNumber') IS NOT NULL
BEGIN SELECT RAISE(ABORT,'participant preprinted vouchers disabled'); END;
-- Only a recorded special-case claim can reach an inventory lookup. Preserve
-- a previously claimed participant voucher or tenant voucher if one exists.
DROP TRIGGER IF EXISTS issue_registration_cards;
CREATE TRIGGER issue_registration_cards
AFTER UPDATE OF status ON registration_payments
WHEN NEW.status='paid' AND OLD.status<>'paid'
BEGIN
 INSERT OR IGNORE INTO registration_cards (registration_id,voucher_code,event_date)
 VALUES (NEW.registration_id,COALESCE(
   CASE
   WHEN EXISTS(SELECT 1 FROM registrations WHERE id=NEW.registration_id AND kind='tenant' AND json_extract(payload_json,'$.batchVoucherNumber') IS NOT NULL)
   THEN (SELECT qr_token FROM tenant_batch_vouchers WHERE registration_id=NEW.registration_id)
   WHEN EXISTS(SELECT 1 FROM registrations WHERE id=NEW.registration_id AND kind='peserta' AND json_extract(payload_json,'$.batchVoucherNumber') IS NOT NULL)
   THEN (SELECT qr_token FROM participant_batch_vouchers WHERE registration_id=NEW.registration_id)
   END,
   'FSP26-V-' || lower(hex(randomblob(16)))
 ),'2026-12-27');
END;
