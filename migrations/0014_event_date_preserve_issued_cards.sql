-- Existing issued documents keep their original printed date and QR identifiers.
ALTER TABLE registration_cards ADD COLUMN event_date TEXT NOT NULL DEFAULT '2026-12-20'
  CHECK (event_date IN ('2026-12-20', '2026-12-27'));

DROP TRIGGER issue_registration_cards;
CREATE TRIGGER issue_registration_cards
AFTER UPDATE OF status ON registration_payments
WHEN NEW.status = 'paid' AND OLD.status <> 'paid'
BEGIN
  INSERT OR IGNORE INTO registration_cards (registration_id, voucher_code, event_date)
  VALUES (NEW.registration_id, COALESCE(
    (SELECT qr_token FROM tenant_batch_vouchers WHERE registration_id = NEW.registration_id),
    'FSP26-V-' || lower(hex(randomblob(16)))
  ), '2026-12-27');
END;

-- Prevent an identical manual payment proof from issuing multiple registrations.
CREATE UNIQUE INDEX registration_manual_proof_unique
ON registrations(json_extract(payload_json, '$.manualProofHash'))
WHERE json_extract(payload_json, '$.manualProofHash') IS NOT NULL;
