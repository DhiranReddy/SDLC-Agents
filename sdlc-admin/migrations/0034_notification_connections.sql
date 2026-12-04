ALTER TABLE notification_channels DROP CONSTRAINT notification_channels_kind_check;
ALTER TABLE notification_channels ADD CONSTRAINT notification_channels_kind_check
  CHECK (kind IN ('slack', 'teams', 'telegram', 'outlook', 'gmail'));
ALTER TABLE notification_channels
  ADD COLUMN connection_method varchar(20) NOT NULL DEFAULT 'manual'
    CHECK (connection_method IN ('manual', 'slack_oauth', 'telegram_pairing')),
  ADD COLUMN destination varchar(200),
  ADD COLUMN last_tested_at timestamptz,
  ADD COLUMN last_error text;

CREATE TABLE notification_connection_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  provider varchar(20) NOT NULL CHECK (provider IN ('slack', 'telegram')),
  token_hash varchar(64) NOT NULL UNIQUE,
  options jsonb NOT NULL,
  target_ciphertext text,
  destination varchar(200),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE INDEX ix_notification_connection_expiry ON notification_connection_requests(expires_at);
