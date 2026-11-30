CREATE TABLE IF NOT EXISTS orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(200) NOT NULL,
  slug varchar(100) NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  email varchar(320) NOT NULL,
  name varchar(200),
  role varchar(20) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_users_org_id UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name varchar(200) NOT NULL,
  repo_owner varchar(200) NOT NULL,
  repo_name varchar(200) NOT NULL,
  default_base_branch varchar(200) NOT NULL DEFAULT 'main',
  branch_template varchar(300) NOT NULL DEFAULT 'feat/{{run_id}}-{{slug}}',
  github_installation_id bigint,
  repo_profile jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_projects_org_id UNIQUE (org_id, repo_owner, repo_name)
);

CREATE TABLE IF NOT EXISTS runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  status varchar(30) NOT NULL DEFAULT 'queued',
  intake_kind varchar(20) NOT NULL DEFAULT 'prompt',
  intake_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  title varchar(300) NOT NULL,
  base_branch varchar(200),
  head_branch varchar(300),
  head_sha varchar(64),
  pr_url text,
  pr_number integer,
  analysis_summary text,
  analysis_confidence varchar(20),
  analysis_risk varchar(20),
  analysis_hash varchar(64),
  checkpoint_thread_id varchar(200),
  error_message text,
  tokens_used bigint NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_runs_project_created ON runs(project_id, created_at);
CREATE INDEX IF NOT EXISTS ix_runs_status ON runs(status);

CREATE TABLE IF NOT EXISTS findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  file_path text NOT NULL,
  symbol jsonb,
  line_start integer,
  line_end integer,
  change_type varchar(20) NOT NULL,
  rationale text NOT NULL,
  proposed_change text NOT NULL,
  diff_sketch text,
  blast_radius jsonb NOT NULL DEFAULT '[]'::jsonb,
  tests_affected jsonb NOT NULL DEFAULT '[]'::jsonb,
  risk varchar(20) NOT NULL DEFAULT 'low',
  confidence varchar(20) NOT NULL DEFAULT 'medium',
  is_approved boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_findings_run_id UNIQUE (run_id, ordinal)
);
CREATE INDEX IF NOT EXISTS ix_findings_run ON findings(run_id);

CREATE TABLE IF NOT EXISTS approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  decided_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_by_email varchar(320) NOT NULL,
  decision varchar(20) NOT NULL,
  comment text,
  approved_finding_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  analysis_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_approvals_run ON approvals(run_id);

CREATE TABLE IF NOT EXISTS run_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  node varchar(80) NOT NULL,
  level varchar(20) NOT NULL DEFAULT 'info',
  message text NOT NULL,
  data jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_run_events_run_id UNIQUE (run_id, seq)
);
CREATE INDEX IF NOT EXISTS ix_run_events_run_seq ON run_events(run_id, seq);

CREATE TABLE IF NOT EXISTS audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES orgs(id) ON DELETE SET NULL,
  run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
  actor varchar(320) NOT NULL,
  action varchar(100) NOT NULL,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_audit_org_created ON audit_log(org_id, created_at);

CREATE TABLE IF NOT EXISTS github_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  installation_id bigint NOT NULL UNIQUE,
  account_login varchar(200) NOT NULL,
  account_type varchar(40),
  suspended_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE orgs ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE users ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE projects ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE projects ALTER COLUMN is_active SET DEFAULT true;
ALTER TABLE runs ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE runs ALTER COLUMN status SET DEFAULT 'queued';
ALTER TABLE runs ALTER COLUMN intake_kind SET DEFAULT 'prompt';
ALTER TABLE runs ALTER COLUMN intake_payload SET DEFAULT '{}'::jsonb;
ALTER TABLE runs ALTER COLUMN tokens_used SET DEFAULT 0;
ALTER TABLE findings ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE approvals ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE run_events ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE audit_log ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE github_installations ALTER COLUMN id SET DEFAULT gen_random_uuid();

CREATE TABLE IF NOT EXISTS schema_migrations (
  name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['orgs', 'users', 'projects', 'runs', 'findings', 'approvals', 'github_installations']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', 'trg_' || table_name || '_updated_at', table_name);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', 'trg_' || table_name || '_updated_at', table_name);
  END LOOP;
END;
$$;
