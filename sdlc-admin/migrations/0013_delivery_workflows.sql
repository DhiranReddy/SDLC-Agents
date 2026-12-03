ALTER TABLE projects
  ADD COLUMN delivery_config jsonb,
  ADD COLUMN delivery_revision integer NOT NULL DEFAULT 0;

CREATE TABLE delivery_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation IN ('deploy', 'rollback', 'health_check')),
  environment text NOT NULL,
  version text NOT NULL,
  commit_sha text NOT NULL,
  config_revision integer NOT NULL,
  repository_url text NOT NULL,
  workflow_id text NOT NULL,
  workflow_ref text NOT NULL,
  workflow_sha text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatching', 'queued', 'in_progress', 'completed', 'unknown', 'cancelled')),
  provider_run_id text,
  provider_url text,
  conclusion text,
  error text,
  requested_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_actions_project_created ON delivery_actions(project_id, created_at DESC);
