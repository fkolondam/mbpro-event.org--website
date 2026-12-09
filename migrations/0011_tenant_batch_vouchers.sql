CREATE TABLE IF NOT EXISTS tenant_batch_vouchers (
  voucher_number TEXT PRIMARY KEY CHECK (voucher_number GLOB 'FSP-V-T-A[0-9][0-9][0-9][0-9]' AND voucher_number <> 'FSP-V-T-A0000'),
  qr_token TEXT NOT NULL UNIQUE DEFAULT ('FSP26-A-' || lower(hex(randomblob(16)))),
  claim_key TEXT NOT NULL DEFAULT (lower(hex(randomblob(32)))),
  registration_id TEXT UNIQUE REFERENCES registrations(id)
);
WITH RECURSIVE inventory(n) AS (
  VALUES (1) UNION ALL SELECT n + 1 FROM inventory WHERE n < 9999
)
INSERT OR IGNORE INTO tenant_batch_vouchers (voucher_number)
SELECT printf('FSP-V-T-A%04d', n) FROM inventory;
CREATE TRIGGER IF NOT EXISTS claim_tenant_batch_voucher
AFTER INSERT ON registrations
WHEN NEW.kind = 'tenant' AND json_extract(NEW.payload_json, '$.batchVoucherNumber') IS NOT NULL
BEGIN
  UPDATE tenant_batch_vouchers SET registration_id = NEW.id
  WHERE voucher_number = json_extract(NEW.payload_json, '$.batchVoucherNumber')
    AND registration_id IS NULL;
  SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'tenant voucher unavailable') END;
END;
