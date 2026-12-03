ALTER TABLE projects
  ADD COLUMN ticket_automation jsonb NOT NULL DEFAULT '{"enabled": false, "trigger_label": "agent-fix"}'::jsonb;

CREATE TABLE ticket_automation_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  integration_id uuid NOT NULL REFERENCES ticket_integrations(id) ON DELETE CASCADE,
  provider varchar(20) NOT NULL CHECK (provider IN ('jira', 'azure_boards')),
  external_id varchar(50) NOT NULL,
  trigger_label varchar(100) NOT NULL,
  content_hash char(64) NOT NULL,
  ticket_snapshot jsonb NOT NULL,
  source_delivery_id varchar(200) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approving', 'started', 'rejected', 'stale')),
  run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  approved_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  rejected_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CONSTRAINT uq_ticket_automation_proposal_content UNIQUE (integration_id, external_id, content_hash)
);

CREATE INDEX ix_ticket_automation_proposals_inbox
  ON ticket_automation_proposals (org_id, status, created_at DESC);
CREATE INDEX ix_ticket_automation_proposals_project
  ON ticket_automation_proposals (project_id, created_at DESC);
