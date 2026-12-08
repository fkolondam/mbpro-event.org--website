CREATE TABLE IF NOT EXISTS registration_cards (
  registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
  card_code TEXT NOT NULL UNIQUE DEFAULT ('FSP26-C-' || lower(hex(randomblob(16)))),
  voucher_number TEXT GENERATED ALWAYS AS ('FSP-V-' || substr(registration_id, 5)) STORED UNIQUE,
  voucher_code TEXT NOT NULL UNIQUE DEFAULT ('FSP26-V-' || lower(hex(randomblob(16)))),
  issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  card_qr_png BLOB,
  voucher_qr_png BLOB,
  mail_message_id TEXT,
  mail_claim_until INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER IF NOT EXISTS issue_registration_cards
AFTER UPDATE OF status ON registration_payments
WHEN NEW.status = 'paid' AND OLD.status <> 'paid'
BEGIN
  INSERT OR IGNORE INTO registration_cards (registration_id) VALUES (NEW.registration_id);
END;

INSERT OR IGNORE INTO registration_cards (registration_id, issued_at)
SELECT registration_id, COALESCE(paid_at, CURRENT_TIMESTAMP)
FROM registration_payments WHERE status = 'paid';
