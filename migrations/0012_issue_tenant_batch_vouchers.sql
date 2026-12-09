DROP TRIGGER IF EXISTS issue_registration_cards;
CREATE TRIGGER issue_registration_cards
AFTER UPDATE OF status ON registration_payments
WHEN NEW.status = 'paid' AND OLD.status <> 'paid'
BEGIN
  INSERT OR IGNORE INTO registration_cards (registration_id, voucher_code)
  VALUES (NEW.registration_id, COALESCE(
    (SELECT qr_token FROM tenant_batch_vouchers WHERE registration_id = NEW.registration_id),
    'FSP26-V-' || lower(hex(randomblob(16)))
  ));
END;
