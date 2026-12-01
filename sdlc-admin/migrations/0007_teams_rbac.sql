-- Teams and role-based access.
-- A user can belong to several teams (orgs); team_memberships holds their role in each. users.org_id / users.role are
-- the team the user currently works in and their role there (kept in sync when they switch teams).
-- Roles: super_admin (everything), developer ("Solution developer": fix and push feature branches),
-- contributor (read tickets and prepare fixes; a developer or super admin pushes them by run id).

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
UPDATE users SET role = CASE role
  WHEN 'org_admin' THEN 'super_admin' WHEN 'project_admin' THEN 'developer' WHEN 'viewer' THEN 'contributor' ELSE role END;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('super_admin', 'developer', 'contributor'));

ALTER TABLE org_invites DROP CONSTRAINT IF EXISTS org_invites_role_check;
UPDATE org_invites SET role = CASE role
  WHEN 'org_admin' THEN 'super_admin' WHEN 'project_admin' THEN 'developer' WHEN 'viewer' THEN 'contributor' ELSE role END;
ALTER TABLE org_invites ADD CONSTRAINT org_invites_role_check CHECK (role IN ('super_admin', 'developer', 'contributor'));

CREATE TABLE team_memberships (
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role varchar(20) NOT NULL CHECK (role IN ('super_admin', 'developer', 'contributor')),
  is_active boolean NOT NULL DEFAULT true,
  added_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX ix_team_memberships_user ON team_memberships(user_id);

INSERT INTO team_memberships (org_id, user_id, role, is_active, created_at)
SELECT org_id, id, role, is_active, created_at FROM users;

-- Every new user (Google, GitHub, password sign-up, dev login) is a member of the team they are created in.
CREATE FUNCTION add_initial_team_membership() RETURNS trigger AS $$
BEGIN
  INSERT INTO team_memberships (org_id, user_id, role) VALUES (NEW.org_id, NEW.id, NEW.role) ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER tr_users_initial_membership AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION add_initial_team_membership();

ALTER TABLE orgs ADD COLUMN created_by_id uuid REFERENCES users(id) ON DELETE SET NULL;

-- Contributor fixes stop at 'prepared' (checked, saved, not pushed); pushed later by a developer or super admin.
ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_status_check;
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_status_check CHECK (status IN (
  'queued', 'cloning', 'preparing', 'fixing', 'verifying', 'pushing', 'needs_input', 'prepared',
  'ready_for_test', 'failed', 'cancelled', 'pr_raised', 'merged', 'closed'));
ALTER TABLE agent_runs ADD COLUMN push_requested_by_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE agent_runs ADD COLUMN pr_raised_by_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE agent_runs ADD COLUMN pr_closed_by_id uuid REFERENCES users(id) ON DELETE SET NULL;

-- Activity views (super admin): prompts per team, sign-in sessions per user (audit_log is already indexed by org).
CREATE INDEX ix_chat_sessions_org ON chat_sessions(org_id, updated_at DESC);
CREATE INDEX ix_auth_sessions_created ON auth_sessions(created_at DESC);
