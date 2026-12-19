-- Independent send ledger: a draft is never counted as sent.
CREATE TABLE registration_auto_send_jobs (
 job_id TEXT PRIMARY KEY REFERENCES registration_notification_outbox(job_id) ON DELETE CASCADE,
 state TEXT NOT NULL CHECK(state IN ('attempting','review','sent')),
 reason TEXT,
 attempted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE registration_auto_send_budget (
 utc_day TEXT PRIMARY KEY,
 reserved INTEGER NOT NULL CHECK(reserved>=0)
);
