import type pg from "pg";
import { audit } from "../audit.js";
import { inTransaction } from "../db.js";
import { AppError, conflict } from "../errors.js";
import { hashPassword } from "./passwords.js";

export type OAuthIdentityKind = "google" | "github";

export interface OAuthIdentity {
  kind: OAuthIdentityKind;
  /** Stable provider user id (Google `sub`, GitHub numeric id). */
  subject: string;
  /** Verified by the provider. */
  email: string;
  name: string | null;
  picture: string | null;
  /** Google Workspace domain; users from the same domain share an org. Never set for GitHub. */
  hosted_domain: string | null;
}

const column: Record<OAuthIdentityKind, "google_sub" | "github_id"> = { google: "google_sub", github: "github_id" };
const label: Record<OAuthIdentityKind, string> = { google: "Google", github: "GitHub" };

async function createOrg(client: pg.PoolClient, hostedDomain: string | null, fallbackName: string): Promise<{ orgId: string; role: string }> {
  if (hostedDomain) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`org-domain:${hostedDomain}`]);
    const org = await client.query<{ id: string }>("SELECT id FROM orgs WHERE domain = $1", [hostedDomain]);
    if (org.rows[0]) return { orgId: org.rows[0].id, role: "developer" };
    const created = await client.query<{ id: string }>("INSERT INTO orgs (name, domain) VALUES ($1, $1) RETURNING id", [hostedDomain]);
    return { orgId: created.rows[0].id, role: "super_admin" };
  }
  const created = await client.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [fallbackName.slice(0, 200)]);
  return { orgId: created.rows[0].id, role: "super_admin" };
}

/**
 * Sign-in and sign-up in one step for Google and GitHub.
 * An existing verified account with the same email is linked. An unverified (email + password) account with the
 * same email is never merged: whoever registered it may not own the address, and anything they configured
 * (webhooks, connections, projects) must not be inherited. It is deleted when empty, otherwise deactivated and
 * detached from the email, and the verified user gets a fresh account.
 */
export async function upsertOAuthUser(identity: OAuthIdentity): Promise<{ id: string; is_new: boolean }> {
  const idColumn = column[identity.kind];
  return inTransaction(async (client) => {
    const existing = await client.query<{ id: string; is_active: boolean }>(
      `UPDATE users SET name = COALESCE($2, name), picture_url = COALESCE($3, picture_url)
       WHERE ${idColumn} = $1 RETURNING id, is_active`,
      [identity.subject, identity.name, identity.picture],
    );
    if (existing.rows[0]) {
      if (!existing.rows[0].is_active) throw new AppError(403, "Your account has been deactivated");
      return { id: existing.rows[0].id, is_new: false };
    }

    const sameEmail = await client.query<{ id: string; org_id: string; is_active: boolean; linked: string | null; email_verified: boolean }>(
      `SELECT id, org_id, is_active, ${idColumn} AS linked, email_verified FROM users WHERE lower(email) = $1 FOR UPDATE`,
      [identity.email],
    );
    const match = sameEmail.rows[0];
    if (match && match.email_verified) {
      if (!match.is_active) throw new AppError(403, "Your account has been deactivated");
      // /auth/dev-login stores a "dev:<email>" placeholder; a real Google sign-in for that email replaces it.
      const devPlaceholder = identity.kind === "google" && match.linked?.startsWith("dev:");
      if (match.linked && !devPlaceholder) throw conflict(`This email is already linked to a different ${label[identity.kind]} account`);
      await client.query(
        `UPDATE users SET ${idColumn} = $2, name = COALESCE(name, $3), picture_url = COALESCE(picture_url, $4) WHERE id = $1`,
        [match.id, identity.subject, identity.name, identity.picture],
      );
      await audit(match.org_id, identity.email, "user.link_identity", { provider: identity.kind }, client);
      return { id: match.id, is_new: false };
    }
    if (match) await retireUnverifiedAccount(client, match.id, match.org_id, identity.email);

    const { orgId, role } = await createOrg(client, identity.hosted_domain, identity.name ?? identity.email);
    const created = await client.query<{ id: string }>(
      `INSERT INTO users (org_id, ${idColumn}, email, name, picture_url, role, email_verified)
       VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id`,
      [orgId, identity.subject, identity.email, identity.name, identity.picture, role],
    );
    await audit(orgId, identity.email, "user.signup", { role, method: identity.kind }, client);
    return { id: created.rows[0].id, is_new: true };
  });
}

/** Removes an unverified account that claims an email now proven by Google or GitHub. */
async function retireUnverifiedAccount(client: pg.PoolClient, userId: string, orgId: string, email: string): Promise<void> {
  const usage = await client.query<{ members: number; has_data: boolean }>(
    `SELECT (SELECT count(*)::int FROM users WHERE org_id = $1) AS members,
            EXISTS (SELECT 1 FROM projects WHERE org_id = $1)
              OR EXISTS (SELECT 1 FROM notification_channels WHERE org_id = $1)
              OR EXISTS (SELECT 1 FROM oauth_connections WHERE user_id = $2)
              OR EXISTS (SELECT 1 FROM chat_sessions WHERE user_id = $2) AS has_data`,
    [orgId, userId],
  );
  const { members, has_data: hasData } = usage.rows[0];
  if (!hasData) {
    // Nothing configured: remove it entirely (the org delete cascades to the user and its sessions).
    if (members === 1) await client.query("DELETE FROM orgs WHERE id = $1", [orgId]);
    else await client.query("DELETE FROM users WHERE id = $1", [userId]);
  } else {
    // Keep the data for an administrator to review, but cut it off from the verified owner.
    await client.query(
      `UPDATE users SET is_active = false, email = $2 WHERE id = $1`,
      [userId, `unverified+${userId}@invalid`],
    );
    await client.query(
      "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'email_claimed_by_verified_owner' WHERE user_id = $1 AND revoked_at IS NULL",
      [userId],
    );
    await client.query("DELETE FROM oauth_connections WHERE user_id = $1", [userId]);
  }
  const orgStillExists = hasData || members > 1;
  await audit(orgStillExists ? orgId : null, email, "user.unverified_account_retired", { user_id: userId, org_id: orgId, deleted: !hasData }, client);
}

/** Email + password sign-up. The address is unverified, so the user always gets a personal workspace. */
export async function createPasswordUser(input: { email: string; password: string; name: string }): Promise<{ id: string }> {
  const passwordHash = await hashPassword(input.password);
  return inTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`user-email:${input.email}`]);
    const taken = await client.query("SELECT 1 FROM users WHERE lower(email) = $1", [input.email]);
    if (taken.rowCount) throw conflict("An account with this email already exists. Sign in instead.");
    const { orgId, role } = await createOrg(client, null, `${input.name}'s workspace`);
    const created = await client.query<{ id: string }>(
      `INSERT INTO users (org_id, email, name, role, password_hash, email_verified)
       VALUES ($1, $2, $3, $4, $5, false) RETURNING id`,
      [orgId, input.email, input.name, role, passwordHash],
    );
    await audit(orgId, input.email, "user.signup", { role, method: "password" }, client);
    return { id: created.rows[0].id };
  });
}
