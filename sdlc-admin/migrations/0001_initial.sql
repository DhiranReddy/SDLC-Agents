-- SDLC Agent schema.
-- Identity:      orgs, users, auth_sessions, oauth_states, oauth_connections
-- Projects:      projects, repositories, ticket_integrations
-- Work:          tickets, chat_sessions, chat_messages, agent_runs, run_events, jobs
-- Notifications: notification_channels, notifications, webhook_events
-- Compliance:    audit_log

CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(200) NOT NULL,
  -- Google Workspace domain (hd claim); users signing in from this domain join this org.
  domain varchar(255) UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  google_sub varchar(255) NOT NULL UNIQUE,
  email varchar(320) NOT NULL UNIQUE,
  name varchar(200),
  picture_url text,
  role varchar(20) NOT NULL DEFAULT 'developer'
    CHECK (role IN ('org_admin', 'project_admin', 'developer', 'viewer')),
  is_active boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_users_org ON users(org_id);

-- One row per signed-in device. Only the SHA-256 of the refresh token is stored.
CREATE TABLE auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash char(64) NOT NULL UNIQUE,
  previous_token_hash char(64),
  expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason varchar(50),
  user_agent varchar(500),
  ip varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX ix_auth_sessions_previous ON auth_sessions(previous_token_hash);

-- Short-lived state for OAuth redirects (Google sign-in and tool connections), with PKCE verifier.
CREATE TABLE oauth_states (
  state varchar(64) PRIMARY KEY,
  purpose varchar(40) NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  code_verifier varchar(128) NOT NULL,
  nonce varchar(64),
  redirect_to text,
  expires_at timestamptz NOT NULL
);

-- A user's OAuth connection to GitHub, Azure DevOps (Repos + Boards) or Atlassian (Jira).
CREATE TABLE oauth_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider varchar(20) NOT NULL CHECK (provider IN ('github', 'azure_devops', 'atlassian')),
  account_id varchar(255) NOT NULL,
  account_name varchar(255),
  access_token_ciphertext text NOT NULL,
  refresh_token_ciphertext text,
  token_expires_at timestamptz,
  scopes text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_oauth_connections_user_provider UNIQUE (user_id, provider)
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name varchar(200) NOT NULL,
  description text,
  -- Branch fixes start from (e.g. dev) and pull requests target.
  default_branch varchar(255) NOT NULL,
  -- Detected toolchain plus user overrides: image, install/build/lint/test commands.
  run_config jsonb NOT NULL,
  -- Agent limits: max_files_changed, max_lines_changed, protected_paths, max_attempts.
  policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_projects_org_name ON projects(org_id, lower(name));

CREATE TABLE repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  provider varchar(20) NOT NULL CHECK (provider IN ('github', 'azure_devops')),
  url text NOT NULL,
  owner varchar(200) NOT NULL,
  azure_project varchar(200),
  name varchar(200) NOT NULL,
  branches text[] NOT NULL,
  connection_id uuid REFERENCES oauth_connections(id) ON DELETE SET NULL,
  CONSTRAINT uq_repositories_org_url UNIQUE (org_id, url)
);

CREATE TABLE ticket_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  provider varchar(20) NOT NULL CHECK (provider IN ('jira', 'azure_boards')),
  connection_id uuid REFERENCES oauth_connections(id) ON DELETE SET NULL,
  -- Jira: https://<site>.atlassian.net and the Atlassian cloud id. Azure: https://dev.azure.com/<org>.
  site_url text NOT NULL,
  cloud_id varchar(100),
  -- Jira project key, or Azure DevOps project name.
  project_key varchar(200) NOT NULL,
  acceptance_criteria_field varchar(200),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Latest snapshot of each ticket read by the agent; each run keeps its own copy too.
CREATE TABLE tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  integration_id uuid NOT NULL REFERENCES ticket_integrations(id) ON DELETE CASCADE,
  external_id varchar(50) NOT NULL,
  title text NOT NULL,
  status varchar(100),
  details jsonb NOT NULL,
  fetched_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_tickets_integration_external UNIQUE (integration_id, external_id)
);

CREATE TABLE chat_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title varchar(200) NOT NULL DEFAULT 'New chat',
  -- Conversation context the agent works with: the current ticket and project.
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  ticket_id uuid REFERENCES tickets(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_chat_sessions_user ON chat_sessions(user_id, updated_at DESC);

CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ticket_id uuid REFERENCES tickets(id) ON DELETE SET NULL,
  chat_session_id uuid REFERENCES chat_sessions(id) ON DELETE SET NULL,
  requested_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  status varchar(30) NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued', 'cloning', 'preparing', 'fixing', 'verifying', 'pushing', 'needs_input',
    'ready_for_test', 'failed', 'cancelled', 'pr_raised', 'merged', 'closed')),
  ticket_snapshot jsonb NOT NULL,
  -- Extra guidance from the user (answers to clarifying questions, follow-up feedback).
  instructions text,
  base_branch varchar(255) NOT NULL,
  branch varchar(255),
  commit_sha varchar(64),
  attempts integer NOT NULL DEFAULT 0,
  summary text,
  root_cause text,
  test_instructions text,
  changed_files jsonb NOT NULL DEFAULT '[]'::jsonb,
  check_results jsonb NOT NULL DEFAULT '[]'::jsonb,
  pr_url text,
  pr_number integer,
  error text,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX ix_agent_runs_org_created ON agent_runs(org_id, created_at DESC);
CREATE INDEX ix_agent_runs_branch ON agent_runs(branch);

CREATE TABLE chat_messages (
  id bigserial PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role varchar(20) NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_chat_messages_session ON chat_messages(session_id, id);

-- Step-by-step progress of a run, streamed to the chat console.
CREATE TABLE run_events (
  id bigserial PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step varchar(40) NOT NULL,
  level varchar(10) NOT NULL DEFAULT 'info',
  message text NOT NULL,
  data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_run_events_run ON run_events(run_id, id);

-- Durable background jobs (fix runs, notification deliveries), claimed with SKIP LOCKED.
CREATE TABLE jobs (
  id bigserial PRIMARY KEY,
  kind varchar(40) NOT NULL,
  payload jsonb NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 1,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_jobs_ready ON jobs(status, run_after);

CREATE TABLE notification_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  -- NULL applies the channel to every project in the org.
  project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
  kind varchar(20) NOT NULL CHECK (kind IN ('slack', 'teams', 'outlook', 'gmail')),
  name varchar(200) NOT NULL,
  -- Slack/Teams webhook URL, or a JSON list of email recipients; encrypted.
  target_ciphertext text NOT NULL,
  events text[] NOT NULL,
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL,
  event varchar(40) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX ix_notifications_run ON notifications(run_id);

-- Inbound webhook deliveries, recorded so each is processed exactly once.
CREATE TABLE webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider varchar(20) NOT NULL,
  delivery_id varchar(200) NOT NULL,
  event varchar(100) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_webhook_events_delivery UNIQUE (provider, delivery_id)
);

CREATE TABLE audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES orgs(id) ON DELETE SET NULL,
  actor varchar(320) NOT NULL,
  action varchar(100) NOT NULL,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_audit_log_org_created ON audit_log(org_id, created_at DESC);
