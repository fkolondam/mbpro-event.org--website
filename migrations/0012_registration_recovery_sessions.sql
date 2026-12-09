-- Preserve the original registration session as the immutable transfer snapshot.
-- Independent recovery sessions share the same registration, not its original token.
CREATE TABLE registration_recovery_sessions (
  session_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  registration_seq INTEGER NOT NULL REFERENCES registrations(seq) ON DELETE CASCADE,
  recovery_token_hash TEXT NOT NULL REFERENCES registration_recovery_tokens(token_hash) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX recovery_sessions_registration_idx ON registration_recovery_sessions(registration_id,session_seq);

-- The original browser counts as one active session. Eviction is atomic with insertion.
CREATE TRIGGER registration_recovery_session_limit
AFTER INSERT ON registration_recovery_sessions
BEGIN
  DELETE FROM registration_recovery_sessions
  WHERE registration_id=NEW.registration_id AND (
    expires_at<=NEW.created_at OR recovery_token_hash IN (
      SELECT token_hash FROM registration_recovery_tokens
      WHERE revoked_at IS NOT NULL OR expires_at<=NEW.created_at
    )
  );
  UPDATE registration_sessions SET expires_at=0
  WHERE registration_id=NEW.registration_id AND expires_at>NEW.created_at
    AND (SELECT count(*) FROM registration_recovery_sessions WHERE registration_id=NEW.registration_id)>=5;
  DELETE FROM registration_recovery_sessions
  WHERE registration_id=NEW.registration_id AND session_seq NOT IN (
    SELECT session_seq FROM registration_recovery_sessions
    WHERE registration_id=NEW.registration_id ORDER BY session_seq DESC LIMIT 5
  );
END;

CREATE TRIGGER registration_recovery_token_revoked
AFTER UPDATE OF revoked_at ON registration_recovery_tokens
WHEN NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM registration_recovery_sessions WHERE recovery_token_hash=NEW.token_hash;
END;
