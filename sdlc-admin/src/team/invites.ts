import { audit } from "../audit.js";
import { randomToken, sha256 } from "../auth/tokens.js";
import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { AppError, conflict, forbidden, notFound } from "../errors.js";
import type { AuthenticatedUser, UserRole } from "../models.js";

export const INVITE_TTL_DAYS = 7;

export interface Invite {
  id: string;
  email: string;
  role: UserRole;
  invited_by: { name: string | null; email: string } | null;
  expires_at: string;
  expired: boolean;
  created_at: string;
}

export interface InviteLookup {
  org_name: string;
  inviter: { name: string | null; email: string } | null;
  email: string;
  role: UserRole;
  expires_at: string;
  expired: boolean;
  status: "pending" | "accepted" | "revoked";
}

interface InviteRow {
  id: string;
  email: string;
  role: UserRole;
  inviter_name: string | null;
  inviter_email: string | null;
  expires_at: Date;
  created_at: Date;
}

function toInvite(row: InviteRow): Invite {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    invited_by: row.inviter_email ? { name: row.inviter_name, email: row.inviter_email } : null,
    expires_at: row.expires_at.toISOString(),
    expired: row.expires_at.getTime() <= Date.now(),
    created_at: row.created_at.toISOString(),
  };
}

export function inviteUrl(token: string, frontend = settings.APP_FRONTEND_URL): string {
  const url = new URL("/invite", frontend);
  url.searchParams.set("token", token);
  return url.toString();
}

const inviteSelect = `SELECT i.id, i.email, i.role, u.name AS inviter_name, u.email AS inviter_email, i.expires_at, i.created_at
  FROM org_invites i LEFT JOIN users u ON u.id = i.invited_by_id`;

/** Creates a 7-day invitation; inviting the same address again replaces its pending link. */
export async function createInvite(
  actor: AuthenticatedUser,
  input: { email: string; role: UserRole },
): Promise<Invite & { invite_url: string }> {
  const email = input.email.trim().toLowerCase();
  const token = randomToken();
  const invite = await inTransaction(async (client) => {
    const member = await client.query("SELECT 1 FROM users WHERE org_id = $1 AND lower(email) = $2", [actor.org_id, email]);
    if (member.rowCount) throw conflict(`${email} is already a member of this workspace`);
    const replaced = await client.query(
      `UPDATE org_invites SET revoked_at = now()
       WHERE org_id = $1 AND lower(email) = $2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`,
      [actor.org_id, email],
    );
    const created = await client.query<{ id: string }>(
      `INSERT INTO org_invites (org_id, email, role, token_hash, invited_by_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6)) RETURNING id`,
      [actor.org_id, email, input.role, sha256(token), actor.id, INVITE_TTL_DAYS],
    );
    await audit(actor.org_id, actor.email, "team.invite_create",
      { invite_id: created.rows[0].id, email, role: input.role, replaced: replaced.rowCount ?? 0 }, client);
    const row = await client.query<InviteRow>(`${inviteSelect} WHERE i.id = $1`, [created.rows[0].id]);
    return toInvite(row.rows[0]);
  });
  return { ...invite, invite_url: inviteUrl(token) };
}

export async function listInvites(orgId: string, db: Queryable = pool): Promise<Invite[]> {
  const result = await db.query<InviteRow>(
    `${inviteSelect} WHERE i.org_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL ORDER BY i.created_at DESC`,
    [orgId],
  );
  return result.rows.map(toInvite);
}

export async function revokeInvite(actor: AuthenticatedUser, inviteId: string): Promise<void> {
  const result = await pool.query<{ email: string }>(
    `UPDATE org_invites SET revoked_at = now()
     WHERE id = $1 AND org_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING email`,
    [inviteId, actor.org_id],
  );
  if (!result.rows[0]) throw notFound("Invitation not found");
  await audit(actor.org_id, actor.email, "team.invite_revoke", { invite_id: inviteId, email: result.rows[0].email });
}

export async function lookupInvite(token: string): Promise<InviteLookup> {
  const result = await pool.query<{
    org_name: string; inviter_name: string | null; inviter_email: string | null; email: string; role: UserRole;
    expires_at: Date; accepted_at: Date | null; revoked_at: Date | null;
  }>(
    `SELECT o.name AS org_name, u.name AS inviter_name, u.email AS inviter_email, i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at
     FROM org_invites i JOIN orgs o ON o.id = i.org_id LEFT JOIN users u ON u.id = i.invited_by_id
     WHERE i.token_hash = $1`,
    [sha256(token)],
  );
  const row = result.rows[0];
  if (!row) throw notFound("This invitation link is not valid");
  return {
    org_name: row.org_name,
    inviter: row.inviter_email ? { name: row.inviter_name, email: row.inviter_email } : null,
    email: row.email,
    role: row.role,
    expires_at: row.expires_at.toISOString(),
    expired: row.expires_at.getTime() <= Date.now(),
    status: row.accepted_at ? "accepted" : row.revoked_at ? "revoked" : "pending",
  };
}

/**
 * Moves the signed-in user into the inviting org with the invited role. Only allowed when their current
 * org is a personal one (no other members, no projects); that org is deleted afterwards.
 */
export async function acceptInvite(user: AuthenticatedUser, token: string): Promise<{ org_id: string; org_name: string; role: UserRole }> {
  return inTransaction(async (client) => {
    const found = await client.query<{
      id: string; org_id: string; org_name: string; email: string; role: UserRole; expires_at: Date;
      accepted_at: Date | null; revoked_at: Date | null;
    }>(
      `SELECT i.id, i.org_id, o.name AS org_name, i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at
       FROM org_invites i JOIN orgs o ON o.id = i.org_id WHERE i.token_hash = $1 FOR UPDATE OF i`,
      [sha256(token)],
    );
    const invite = found.rows[0];
    if (!invite) throw notFound("This invitation link is not valid");
    if (invite.accepted_at) throw new AppError(410, "This invitation has already been used");
    if (invite.revoked_at) throw new AppError(410, "This invitation was revoked; ask an admin for a new one");
    if (invite.expires_at.getTime() <= Date.now()) throw new AppError(410, "This invitation has expired; ask an admin for a new one");

    const me = await client.query<{ org_id: string; email: string; email_verified: boolean; org_name: string }>(
      "SELECT u.org_id, u.email, u.email_verified, o.name AS org_name FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.id = $1 FOR UPDATE OF u",
      [user.id],
    );
    const current = me.rows[0];
    if (!current) throw notFound("User not found");
    if (current.email.toLowerCase() !== invite.email.toLowerCase()) {
      throw forbidden(`This invitation was sent to ${invite.email}; you are signed in as ${current.email}`);
    }
    if (!current.email_verified) throw forbidden("Verify your email address before accepting this invitation");
    if (current.org_id === invite.org_id) throw conflict(`You are already a member of ${invite.org_name}`);

    const usage = await client.query<{ members: number; projects: number }>(
      `SELECT (SELECT count(*)::int FROM users WHERE org_id = $1 AND id <> $2) AS members,
              (SELECT count(*)::int FROM projects WHERE org_id = $1) AS projects`,
      [current.org_id, user.id],
    );
    const { members, projects } = usage.rows[0];
    if (members > 0 || projects > 0) {
      const what = [members > 0 && `${members} other member${members === 1 ? "" : "s"}`, projects > 0 && `${projects} project${projects === 1 ? "" : "s"}`]
        .filter(Boolean).join(" and ");
      throw conflict(`Your current workspace "${current.org_name}" has ${what}. Joining another workspace is only possible from an empty personal workspace; sign in with a different account or remove them first.`);
    }

    const previousOrg = current.org_id;
    await client.query("UPDATE users SET org_id = $2, role = $3 WHERE id = $1", [user.id, invite.org_id, invite.role]);
    // Keep the user's own conversations and tool connections; everything else in the empty org goes with it.
    await client.query("UPDATE chat_sessions SET org_id = $2 WHERE user_id = $1 AND org_id = $3", [user.id, invite.org_id, previousOrg]);
    await client.query("UPDATE oauth_connections SET org_id = $2 WHERE user_id = $1 AND org_id = $3", [user.id, invite.org_id, previousOrg]);
    await client.query("DELETE FROM orgs WHERE id = $1", [previousOrg]);
    await client.query("UPDATE org_invites SET accepted_at = now() WHERE id = $1", [invite.id]);
    await audit(invite.org_id, current.email, "team.invite_accept", { invite_id: invite.id, role: invite.role, previous_org_id: previousOrg }, client);
    return { org_id: invite.org_id, org_name: invite.org_name, role: invite.role };
  });
}
