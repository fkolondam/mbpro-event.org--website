CREATE TABLE IF NOT EXISTS oauth_attempts (state_hash TEXT PRIMARY KEY, sealed_verifier TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_mailbox (id INTEGER PRIMARY KEY CHECK(id=1), mailbox TEXT NOT NULL, sealed_tokens TEXT NOT NULL, updated_at INTEGER NOT NULL);
