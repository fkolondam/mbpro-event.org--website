CREATE TABLE IF NOT EXISTS poc_sender_test_run (id INTEGER PRIMARY KEY CHECK(id=1), nonce_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, claimed_at INTEGER);
