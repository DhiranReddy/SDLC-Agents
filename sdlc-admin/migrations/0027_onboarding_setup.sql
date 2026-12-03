-- Existing accounts have already completed their original setup.
ALTER TABLE users ADD COLUMN onboarding_step text NOT NULL DEFAULT 'complete'
  CHECK (onboarding_step IN ('source', 'jira', 'team', 'complete'));

CREATE TABLE team_creation_requests (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  input_hash text NOT NULL,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, request_id)
);
