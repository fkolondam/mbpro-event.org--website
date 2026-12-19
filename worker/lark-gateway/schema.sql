CREATE TABLE IF NOT EXISTS registration_lark_draft_jobs (
  job_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK(state IN ('attempting','draft_ready','review')),
  draft_id TEXT
);
