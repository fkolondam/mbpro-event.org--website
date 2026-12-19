-- Preserve QR identifiers, batch reservation, voucher numbers and issued_at.
-- Refresh rendered Drive files in place; never reset the staff mail message ID.
CREATE TABLE registration_date_reissues (
 registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
 previous_date TEXT NOT NULL,
 new_date TEXT NOT NULL,
 queued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO registration_date_reissues(registration_id,previous_date,new_date)
SELECT c.registration_id,c.event_date,'2026-12-27'
FROM registration_cards c JOIN registrations r ON r.id=c.registration_id
JOIN registration_payments p ON p.registration_id=c.registration_id AND p.status='paid'
WHERE r.event='fespang-2026' AND r.status NOT IN ('rejected','cancelled') AND c.event_date='2026-12-20';
UPDATE registration_cards SET event_date='2026-12-27'
WHERE registration_id IN (SELECT registration_id FROM registration_date_reissues);
UPDATE registration_drive_exports SET exported_at=NULL
WHERE attachment_type IN ('card','voucher') AND deleted_at IS NULL
AND registration_id IN (SELECT registration_id FROM registration_date_reissues);
