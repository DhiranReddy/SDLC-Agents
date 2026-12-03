DROP INDEX uq_org_invites_pending;

CREATE UNIQUE INDEX uq_org_invites_pending
  ON org_invites (org_id, lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL AND declined_at IS NULL;
