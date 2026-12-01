-- Schema for the chat, account, team, usage and MCP features.

-- Chat: structured messages (plans, tool activity), per-reply token usage and attachments.
ALTER TABLE chat_messages ADD COLUMN kind varchar(20) NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'plan'));
-- Plan payload for kind = 'plan' ({ticket, project, summary, steps[], files[], tests[], risks[], status}),
-- and the tool calls made while writing an assistant reply ({tool_calls: [{name, ok, summary}]}).
ALTER TABLE chat_messages ADD COLUMN data jsonb;
ALTER TABLE chat_messages ADD COLUMN input_tokens integer NOT NULL DEFAULT 0;
ALTER TABLE chat_messages ADD COLUMN output_tokens integer NOT NULL DEFAULT 0;

CREATE TABLE chat_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  -- NULL until the message it was uploaded for is sent.
  message_id bigint REFERENCES chat_messages(id) ON DELETE CASCADE,
  uploaded_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  file_name varchar(255) NOT NULL,
  mime_type varchar(100) NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes > 0),
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_chat_attachments_message ON chat_attachments(message_id);
CREATE INDEX ix_chat_attachments_session ON chat_attachments(session_id);

-- Single-use links for email verification and password reset; only the SHA-256 of the token is stored.
CREATE TABLE email_tokens (
  token_hash char(64) PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose varchar(20) NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_email_tokens_user ON email_tokens(user_id, purpose);

-- Fixed-window attempt counters shared by every API instance (sign-in throttling and similar).
CREATE TABLE rate_limits (
  key varchar(200) PRIMARY KEY,
  count integer NOT NULL,
  reset_at timestamptz NOT NULL
);

-- Invitations to join an organisation.
CREATE TABLE org_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  email varchar(320) NOT NULL,
  role varchar(20) NOT NULL CHECK (role IN ('org_admin', 'project_admin', 'developer', 'viewer')),
  token_hash char(64) NOT NULL UNIQUE,
  invited_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_org_invites_pending ON org_invites(org_id, lower(email)) WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- Organisation settings: monthly AI token budget (NULL = unlimited).
ALTER TABLE orgs ADD COLUMN monthly_token_budget bigint CHECK (monthly_token_budget IS NULL OR monthly_token_budget > 0);

-- External MCP servers an organisation adds to the chat agent's tools (Streamable HTTP).
CREATE TABLE workspace_mcp_servers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name varchar(60) NOT NULL,
  url text NOT NULL,
  -- JSON object of extra request headers (e.g. Authorization), encrypted.
  headers_ciphertext text,
  is_enabled boolean NOT NULL DEFAULT true,
  -- Tool names discovered on the last successful connection.
  tools jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_error text,
  created_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_workspace_mcp_servers_name ON workspace_mcp_servers(org_id, lower(name));
