ALTER TABLE orgs ADD COLUMN personal_owner_id uuid UNIQUE REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE auth_sessions ADD COLUMN active_org_id uuid REFERENCES orgs(id) ON DELETE SET NULL;

-- Preserve existing sessions' context and all existing team data and memberships.
UPDATE auth_sessions s SET active_org_id = u.org_id FROM users u WHERE u.id = s.user_id;

-- Existing workspaces remain teams; give each account a separate, private home.
DO $$
DECLARE
  person record;
  personal_id uuid;
BEGIN
  FOR person IN SELECT id, name, email FROM users LOOP
    INSERT INTO orgs (name, created_by_id, personal_owner_id)
    VALUES (left(COALESCE(person.name, person.email) || '''s workspace', 200), person.id, person.id)
    RETURNING id INTO personal_id;
    INSERT INTO team_memberships (org_id, user_id, role) VALUES (personal_id, person.id, 'super_admin');
    UPDATE users SET org_id = personal_id, role = 'super_admin' WHERE id = person.id;
  END LOOP;
END;
$$;

-- No historical account-wide session activity is copied into team reports.
CREATE TABLE team_session_activity (
  session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  first_used_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  active_seconds double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, org_id)
);
CREATE INDEX ix_team_session_activity_org ON team_session_activity(org_id, first_used_at DESC);
