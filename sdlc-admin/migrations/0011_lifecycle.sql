CREATE TABLE release_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version varchar(200) NOT NULL,
  environment varchar(100) NOT NULL,
  status varchar(30) NOT NULL CHECK (status IN ('succeeded', 'failed', 'rolled_back')),
  commit_sha varchar(64),
  deployment_url text,
  released_at timestamptz NOT NULL,
  recorded_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (commit_sha IS NULL OR commit_sha ~ '^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$')
);
CREATE INDEX ix_release_evidence_project ON release_evidence(org_id, project_id, released_at DESC);

CREATE TABLE operational_health_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  release_id uuid REFERENCES release_evidence(id) ON DELETE SET NULL,
  service varchar(200) NOT NULL,
  status varchar(30) NOT NULL CHECK (status IN ('healthy', 'degraded', 'unhealthy', 'unknown')),
  summary text NOT NULL,
  observed_at timestamptz NOT NULL,
  recorded_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_operational_health_project ON operational_health_evidence(org_id, project_id, observed_at DESC);
