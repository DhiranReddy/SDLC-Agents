ALTER TABLE org_invites ADD COLUMN declined_at timestamptz;

CREATE INDEX ix_org_invites_recipient_pending
  ON org_invites (lower(email), created_at DESC)
  WHERE accepted_at IS NULL AND revoked_at IS NULL AND declined_at IS NULL;
