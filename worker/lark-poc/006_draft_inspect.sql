CREATE TABLE IF NOT EXISTS poc_draft_inspect_run (id INTEGER PRIMARY KEY CHECK(id=1), nonce_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, claimed_at INTEGER);
