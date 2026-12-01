-- Operations: job retries and dead letters, run leases, attachment blob storage.

-- Jobs that exhaust their attempts are kept as 'dead' (dead letters) instead of 'failed'.
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_status_check;
UPDATE jobs SET status = 'dead' WHERE status = 'failed';
ALTER TABLE jobs ADD CONSTRAINT jobs_status_check CHECK (status IN ('queued', 'running', 'done', 'dead'));
-- Request that enqueued the job, so worker logs can be correlated with API logs.
ALTER TABLE jobs ADD COLUMN request_id varchar(128);
ALTER TABLE jobs ADD COLUMN finished_at timestamptz;
CREATE INDEX ix_jobs_dead ON jobs(finished_at DESC) WHERE status = 'dead';
CREATE INDEX ix_jobs_run ON jobs((payload->>'run_id')) WHERE status IN ('queued', 'running');

-- Refreshed by the worker while it executes a run; a run whose lease lapses is recovered as failed.
ALTER TABLE agent_runs ADD COLUMN heartbeat_at timestamptz;

-- Attachment bytes now live in blob storage (src/storage); old rows keep their bytes in `content`.
ALTER TABLE chat_attachments ALTER COLUMN content DROP NOT NULL;
ALTER TABLE chat_attachments ADD COLUMN storage_key text;
ALTER TABLE chat_attachments ADD CONSTRAINT ck_chat_attachments_body CHECK (content IS NOT NULL OR storage_key IS NOT NULL);
CREATE INDEX ix_chat_attachments_unsent ON chat_attachments(created_at) WHERE message_id IS NULL;

-- Blobs whose row was deleted (directly or by cascade); the maintenance job removes them from storage.
CREATE TABLE storage_deletions (
  storage_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION queue_attachment_blob_deletion() RETURNS trigger AS $$
BEGIN
  INSERT INTO storage_deletions (storage_key) VALUES (OLD.storage_key) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tr_chat_attachments_blob_deletion AFTER DELETE ON chat_attachments
  FOR EACH ROW WHEN (OLD.storage_key IS NOT NULL) EXECUTE FUNCTION queue_attachment_blob_deletion();

-- Retention sweeps.
CREATE INDEX ix_run_events_created ON run_events(created_at);
CREATE INDEX ix_rate_limits_reset ON rate_limits(reset_at);
CREATE INDEX ix_email_tokens_expires ON email_tokens(expires_at);
CREATE INDEX ix_auth_sessions_expires ON auth_sessions(expires_at);
