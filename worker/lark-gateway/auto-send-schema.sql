CREATE TABLE IF NOT EXISTS registration_lark_send_jobs (
 job_id TEXT PRIMARY KEY,
 draft_id TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('attempting','review','sent')),
 message_id TEXT UNIQUE,
 sent_at TEXT
);
