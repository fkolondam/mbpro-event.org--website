-- Keep the historical cutoff dynamic. Late corrections must qualify on the next tick.
CREATE INDEX IF NOT EXISTS notification_paid_cutoff_idx
  ON registration_payments(unixepoch(paid_at), registration_id)
  WHERE status='paid';

CREATE INDEX IF NOT EXISTS notification_open_n03_idx
  ON registration_notification_outbox(notification_type, state, registration_id, job_id)
  WHERE notification_type='N03' AND state IN ('pending','draft_ready');

CREATE INDEX IF NOT EXISTS drive_unexported_idx
  ON registration_drive_exports(registration_id, attachment_type)
  WHERE exported_at IS NULL AND deleted_at IS NULL;
