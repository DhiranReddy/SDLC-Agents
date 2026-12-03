CREATE TABLE repository_indexes (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  commit_sha varchar(64) NOT NULL,
  files jsonb NOT NULL,
  truncated boolean NOT NULL,
  truncation_reasons jsonb NOT NULL,
  excluded_count integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, commit_sha)
);
CREATE INDEX repository_indexes_run ON repository_indexes(org_id, run_id, id DESC);
