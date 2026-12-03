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
  status: "pending" | "accepted" | "revoked" | "declined";
}

export interface IncomingInvite extends Invite {
  org_id: string;
  org_name: string;
}

interface InviteState {
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
  declined_at: Date | null;
}

function assertPending(invite: InviteState): void {
  if (invite.accepted_at) throw new AppError(410, "This invitation has already been used");
  if (invite.revoked_at) throw new AppError(410, "This invitation was revoked; ask a super admin for a new one");
  if (invite.declined_at) throw new AppError(410, "This invitation was declined; ask a super admin for a new one");
  if (invite.expires_at.getTime() <= Date.now()) throw new AppError(410, "This invitation has expired; ask a super admin for a new one");
}

async function verifiedRecipientEmail(userId: string, db: Queryable, lock = false): Promise<string> {
  const found = await db.query<{ email: string; email_verified: boolean }>(
    `SELECT email, email_verified FROM users WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [userId],
  );
  const current = found.rows[0];
  if (!current) throw notFound("User not found");
  if (!current.email_verified) throw forbidden("Verify your email address before responding to team invitations");
  return current.email;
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

const inviteSelect = `SELECT i.id, i.org_id, o.name AS org_name, i.email, i.role, u.name AS inviter_name, u.email AS inviter_email, i.expires_at, i.created_at
  FROM org_invites i JOIN orgs o ON o.id = i.org_id LEFT JOIN users u ON u.id = i.invited_by_id`;

/** Creates a 7-day invitation; inviting the same address again replaces its pending link. */
export async function createInvite(
  actor: AuthenticatedUser,
  input: { email: string; role: UserRole },
): Promise<Invite & { invite_url: string }> {
  const token = randomToken();
  return inTransaction((client) => createInviteInTransaction(client, actor, input, token));
}

export async function createInviteInTransaction(
  client: Queryable, actor: AuthenticatedUser, input: { email: string; role: UserRole }, token: string,
): Promise<Invite & { invite_url: string }> {
    const email = input.email.trim().toLowerCase();
    const team = await client.query<{ personal_owner_id: string | null }>("SELECT personal_owner_id FROM orgs WHERE id = $1", [actor.org_id]);
    if (!team.rows[0]) throw notFound("Team not found");
    if (team.rows[0].personal_owner_id) throw forbidden("Create a team before inviting members; your personal workspace is private");
    const member = await client.query(
      "SELECT 1 FROM team_memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND lower(u.email) = $2",
      [actor.org_id, email],
    );
    if (member.rowCount) throw conflict(`${email} is already a member of this team`);
    const replaced = await client.query(
      `UPDATE org_invites SET revoked_at = now()
       WHERE org_id = $1 AND lower(email) = $2 AND accepted_at IS NULL AND revoked_at IS NULL AND declined_at IS NULL RETURNING id`,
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
    return { ...toInvite(row.rows[0]), invite_url: inviteUrl(token) };
}

export async function creationInvite(db: Queryable, id: string, token: string): Promise<Invite & { invite_url: string }> {
  const row = await db.query<InviteRow>(`${inviteSelect} WHERE i.id = $1 AND i.token_hash = $2`, [id, sha256(token)]);
  if (!row.rows[0]) throw notFound("Invitation not found");
  return { ...toInvite(row.rows[0]), invite_url: inviteUrl(token) };
}
export async function listInvites(orgId: string, db: Queryable = pool): Promise<Invite[]> {
  const result = await db.query<InviteRow>(
    `${inviteSelect} WHERE i.org_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.declined_at IS NULL ORDER BY i.created_at DESC`,
    [orgId],
  );
  return result.rows.map(toInvite);
}

export async function listMyInvites(user: AuthenticatedUser, db: Queryable = pool): Promise<IncomingInvite[]> {
  const email = await verifiedRecipientEmail(user.id, db);
  const result = await db.query<InviteRow & { org_id: string; org_name: string }>(
    `${inviteSelect}
     WHERE lower(i.email) = lower($1) AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.declined_at IS NULL
       AND i.expires_at > now() AND o.personal_owner_id IS NULL
     ORDER BY i.created_at DESC, i.id DESC`,
    [email],
  );
  return result.rows.map((row) => ({ ...toInvite(row), org_id: row.org_id, org_name: row.org_name }));
}

export async function revokeInvite(actor: AuthenticatedUser, inviteId: string): Promise<void> {
  const result = await pool.query<{ email: string }>(
    `UPDATE org_invites SET revoked_at = now()
     WHERE id = $1 AND org_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL AND declined_at IS NULL RETURNING email`,
    [inviteId, actor.org_id],
  );
  if (!result.rows[0]) throw notFound("Invitation not found");
  await audit(actor.org_id, actor.email, "team.invite_revoke", { invite_id: inviteId, email: result.rows[0].email });
}

export async function lookupInvite(token: string): Promise<InviteLookup> {
  const result = await pool.query<{
    org_name: string; inviter_name: string | null; inviter_email: string | null; email: string; role: UserRole;
    expires_at: Date; accepted_at: Date | null; revoked_at: Date | null; declined_at: Date | null;
  }>(
    `SELECT o.name AS org_name, u.name AS inviter_name, u.email AS inviter_email, i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at, i.declined_at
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
    status: row.accepted_at ? "accepted" : row.revoked_at ? "revoked" : row.declined_at ? "declined" : "pending",
  };
}

/**
 * Adds the signed-in user to the inviting team with the invited role and makes it their current team.
 * Users can belong to several teams, so their other teams are kept.
 */
export async function acceptInvite(user: AuthenticatedUser, token: string): Promise<{ org_id: string; org_name: string; role: UserRole }> {
  return acceptInvitation(user, { token });
}

export async function acceptMyInvite(user: AuthenticatedUser, inviteId: string): Promise<{ org_id: string; org_name: string; role: UserRole }> {
  return acceptInvitation(user, { id: inviteId });
}

async function acceptInvitation(
  user: AuthenticatedUser, reference: { token: string } | { id: string },
): Promise<{ org_id: string; org_name: string; role: UserRole }> {
  return inTransaction(async (client) => {
    const byToken = "token" in reference;
    const found = await client.query<InviteState & {
      id: string; org_id: string; org_name: string; email: string; role: UserRole; invited_by_id: string | null;
    }>(
      `SELECT i.id, i.org_id, o.name AS org_name, i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at, i.declined_at, i.invited_by_id
       FROM org_invites i JOIN orgs o ON o.id = i.org_id
       WHERE ${byToken ? "i.token_hash = $1" : "i.id = $1 AND lower(i.email) = (SELECT lower(email) FROM users WHERE id = $2)"}
       FOR UPDATE OF i`,
      byToken ? [sha256(reference.token)] : [reference.id, user.id],
    );
    const invite = found.rows[0];
    if (!invite) throw notFound("This invitation link is not valid");
    assertPending(invite);
    const privateTeam = await client.query("SELECT 1 FROM orgs WHERE id = $1 AND personal_owner_id IS NOT NULL", [invite.org_id]);
    if (privateTeam.rowCount) throw forbidden("Personal workspaces cannot be joined");

    const email = await verifiedRecipientEmail(user.id, client, true);
    if (email.toLowerCase() !== invite.email.toLowerCase()) {
      throw forbidden(`This invitation was sent to ${invite.email}; you are signed in as ${email}`);
    }
    const existing = await client.query("SELECT 1 FROM team_memberships WHERE org_id = $1 AND user_id = $2", [invite.org_id, user.id]);
    if (existing.rowCount) throw conflict(`You are already a member of ${invite.org_name}`);

    await client.query(
      "INSERT INTO team_memberships (org_id, user_id, role, added_by_id) VALUES ($1, $2, $3, $4)",
      [invite.org_id, user.id, invite.role, invite.invited_by_id],
    );
    await client.query("UPDATE auth_sessions SET active_org_id = $2 WHERE id = $1 AND user_id = $3", [user.session_id, invite.org_id, user.id]);
    await client.query("UPDATE org_invites SET accepted_at = now() WHERE id = $1", [invite.id]);
    await audit(invite.org_id, email, "team.invite_accept", { invite_id: invite.id, role: invite.role }, client);
    return { org_id: invite.org_id, org_name: invite.org_name, role: invite.role };
  });
}

export async function declineMyInvite(user: AuthenticatedUser, inviteId: string): Promise<void> {
  await inTransaction(async (client) => {
    const found = await client.query<InviteState & { id: string; org_id: string; email: string }>(
      `SELECT i.id, i.org_id, i.email, i.expires_at, i.accepted_at, i.revoked_at, i.declined_at
       FROM org_invites i
       WHERE i.id = $1 AND lower(i.email) = (SELECT lower(email) FROM users WHERE id = $2)
       FOR UPDATE OF i`,
      [inviteId, user.id],
    );
    const invite = found.rows[0];
    if (!invite) throw notFound("Invitation not found");
    assertPending(invite);
    const email = await verifiedRecipientEmail(user.id, client, true);
    if (email.toLowerCase() !== invite.email.toLowerCase()) throw forbidden("This invitation belongs to another account");
    await client.query("UPDATE org_invites SET declined_at = now() WHERE id = $1", [invite.id]);
    await audit(invite.org_id, email, "team.invite_decline", { invite_id: invite.id }, client);
  });
}
