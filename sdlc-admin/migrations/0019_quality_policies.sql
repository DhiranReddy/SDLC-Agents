CREATE TABLE quality_policies (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  policy jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE quality_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence bigserial NOT NULL UNIQUE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  commit_sha varchar(64) NOT NULL CHECK (commit_sha ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  kind text NOT NULL CHECK (kind IN ('sarif', 'coverage', 'dependencies')),
  source text NOT NULL,
  recorded_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  recorded_by text NOT NULL,
  provenance text NOT NULL DEFAULT 'operator_imported' CHECK (provenance = 'operator_imported'),
  evidence jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ix_quality_reports_gate ON quality_reports (org_id, project_id, commit_sha, kind, sequence DESC);

CREATE TABLE quality_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  commit_sha varchar(64) NOT NULL CHECK (commit_sha ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  target_type text NOT NULL CHECK (target_type IN ('finding', 'policy')),
  target_key text NOT NULL,
  reason text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by text
);
CREATE INDEX ix_quality_exceptions_gate ON quality_exceptions (org_id, project_id, commit_sha);
