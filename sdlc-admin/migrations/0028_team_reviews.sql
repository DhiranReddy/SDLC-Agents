CREATE FUNCTION run_review_revision(r agent_runs) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN r.review_diff IS NULL OR (r.fix_patch IS NULL AND r.commit_sha IS NULL)
    THEN NULL
    ELSE encode(sha256(convert_to(jsonb_build_array(r.fix_patch, r.commit_sha, r.base_branch, r.review_diff, r.changed_files, r.check_results)::text, 'UTF8')), 'hex')
  END
$$;

CREATE TABLE run_reviews (
  id bigserial PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  revision text NOT NULL,
  reviewer_user_id uuid NOT NULL REFERENCES users(id),
  decision text NOT NULL CHECK (decision IN ('approved', 'changes_requested')),
  comment text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_run_reviews_run ON run_reviews(run_id, id DESC);
ALTER TABLE agent_runs ADD COLUMN push_approved_revision text;

ALTER TABLE user_notifications ADD COLUMN revision_key text NOT NULL DEFAULT '';
ALTER TABLE user_notifications DROP CONSTRAINT user_notifications_user_id_run_id_event_key;
ALTER TABLE user_notifications ADD CONSTRAINT user_notifications_dedupe UNIQUE (user_id, run_id, event, revision_key);

ALTER TABLE notifications ADD COLUMN revision_key text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX ix_notifications_dedupe ON notifications(channel_id, run_id, event, revision_key) WHERE revision_key <> '';
CREATE TABLE user_notification_deliveries (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  event varchar(40) NOT NULL,
  revision_key text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  error text,
  UNIQUE (user_id, run_id, event, revision_key)
);
