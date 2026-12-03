CREATE TABLE monitoring_config (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  secret_hash bytea
);

CREATE TABLE monitoring_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source varchar(100) NOT NULL,
  fingerprint char(64) NOT NULL,
  alert jsonb NOT NULL,
  release_id uuid REFERENCES release_evidence(id) ON DELETE SET NULL,
  correlation varchar(20) NOT NULL CHECK (correlation IN ('explicit', 'candidate', 'none')),
  status varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approving', 'started', 'rejected')),
  approval_claim_id uuid,
  approved_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  rejected_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);
CREATE UNIQUE INDEX monitoring_pending_fingerprint ON monitoring_proposals(project_id, fingerprint) WHERE status IN ('pending', 'approving');
CREATE INDEX monitoring_proposals_project ON monitoring_proposals(org_id, project_id, created_at DESC);

CREATE TABLE monitoring_deliveries (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source varchar(100) NOT NULL,
  delivery_id varchar(200) NOT NULL,
  payload_hash char(64) NOT NULL,
  proposal_id uuid NOT NULL REFERENCES monitoring_proposals(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, source, delivery_id)
);
