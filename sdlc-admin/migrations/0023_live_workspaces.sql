CREATE TABLE workspace_previews (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  created_by_id uuid NOT NULL REFERENCES users(id),
  commit_sha varchar(64) NOT NULL,
  status varchar(16) NOT NULL CHECK (status IN ('starting','ready','failed','stopped','expired')),
  command varchar(2000) NOT NULL,
  port integer NOT NULL CHECK (port BETWEEN 1024 AND 65535),
  container_id varchar(64),
  error varchar(2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  browser_checked_at timestamptz,
  browser_status varchar(16) CHECK (browser_status IN ('running','passed','failed')),
  browser_started_at timestamptz
);
CREATE UNIQUE INDEX workspace_previews_one_active ON workspace_previews(run_id) WHERE status IN ('starting','ready');
CREATE INDEX workspace_previews_expiry ON workspace_previews(expires_at) WHERE status IN ('starting','ready');
CREATE TABLE workspace_preview_grants (
  token_hash char(64) PRIMARY KEY,
  preview_id uuid NOT NULL REFERENCES workspace_previews(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz
);
CREATE INDEX workspace_preview_grants_expiry ON workspace_preview_grants(expires_at);
