ALTER TABLE projects ADD COLUMN repo_memory text NOT NULL DEFAULT '';

CREATE TABLE user_notification_preferences (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event varchar(40) NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event)
);

CREATE TABLE user_notifications (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  event varchar(40) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE (user_id, run_id, event)
);
CREATE INDEX ix_user_notifications_inbox ON user_notifications(user_id, created_at DESC, id DESC);
