CREATE TABLE pr_readiness_snapshots (
  run_id uuid PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  head_sha varchar(64) NOT NULL,
  snapshot jsonb NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);
