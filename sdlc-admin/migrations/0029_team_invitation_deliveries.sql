CREATE TABLE IF NOT EXISTS team_creation_invites (
  user_id uuid NOT NULL,
  request_id uuid NOT NULL,
  invite_id uuid NOT NULL REFERENCES org_invites(id) ON DELETE CASCADE,
  delivery text NOT NULL DEFAULT 'not_sent' CHECK (delivery IN ('not_sent', 'emailed', 'share_link')),
  PRIMARY KEY (user_id, request_id, invite_id),
  FOREIGN KEY (user_id, request_id) REFERENCES team_creation_requests(user_id, request_id) ON DELETE CASCADE
);
