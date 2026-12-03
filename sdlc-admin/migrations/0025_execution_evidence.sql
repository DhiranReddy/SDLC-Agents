CREATE TABLE execution_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  commit_sha varchar(64) NOT NULL CHECK (commit_sha ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  kind text NOT NULL CHECK (kind IN ('screenshot', 'browser_report')),
  name varchar(120) NOT NULL,
  mime_type text NOT NULL CHECK ((kind = 'screenshot' AND mime_type = 'image/png') OR (kind = 'browser_report' AND mime_type = 'application/json')),
  content bytea NOT NULL CHECK (octet_length(content) <= 2097152),
  content_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, commit_sha, kind, name, content_hash)
);
CREATE INDEX execution_artifacts_run ON execution_artifacts(run_id, created_at, id);
CREATE INDEX execution_artifacts_expiry ON execution_artifacts(created_at);
