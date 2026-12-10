-- Notification dispatch indexes and explicit daily budget. No sending is enabled here.
CREATE INDEX notification_lease_idx ON registration_notification_outbox(state,lease_until);
CREATE TABLE registration_notification_budget (
  utc_day TEXT PRIMARY KEY,
  reserved INTEGER NOT NULL CHECK(reserved>=0)
);
CREATE TABLE registration_notification_attempts (
  job_id TEXT NOT NULL REFERENCES registration_notification_outbox(job_id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('preparing','dispatching','sent','review','retry','cancelled')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(job_id,attempt)
);
