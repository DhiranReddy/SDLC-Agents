-- Sign-in methods beyond Google: GitHub and email + password.
-- A user may have any combination of identities; at least one must be present.

ALTER TABLE users ALTER COLUMN google_sub DROP NOT NULL;
ALTER TABLE users ADD COLUMN github_id varchar(64) UNIQUE;
-- scrypt hash (see src/auth/passwords.ts); NULL when the user has no password.
ALTER TABLE users ADD COLUMN password_hash text;
-- False only for password sign-ups whose address has not been proven by Google or GitHub.
ALTER TABLE users ADD COLUMN email_verified boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD CONSTRAINT ck_users_has_identity
  CHECK (google_sub IS NOT NULL OR github_id IS NOT NULL OR password_hash IS NOT NULL);
