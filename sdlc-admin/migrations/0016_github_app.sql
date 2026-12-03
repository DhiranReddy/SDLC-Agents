CREATE TABLE github_app_installations (
  org_id uuid PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
  installation_id bigint NOT NULL UNIQUE,
  account_id bigint NOT NULL,
  account_login text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('User', 'Organization')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE repositories ADD COLUMN scm_auth_mode text NOT NULL DEFAULT 'oauth'
  CHECK (scm_auth_mode IN ('oauth', 'github_app'));
