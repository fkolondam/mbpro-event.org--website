CREATE TABLE IF NOT EXISTS doit_webhook_receipts (
 event_id TEXT PRIMARY KEY NOT NULL,
 event_type TEXT NOT NULL,
 payment_id TEXT,
 reference TEXT,
 payment_status TEXT,
 body_hash TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);