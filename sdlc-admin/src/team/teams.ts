import type pg from "pg";
import { createHmac } from "node:crypto";
import { audit } from "../audit.js";
import { randomToken, sha256 } from "../auth/tokens.js";
import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { badRequest, conflict, forbidden, notConfigured, notFound } from "../errors.js";
import type { AuthenticatedUser, UserRole } from "../models.js";
import { createInviteInTransaction, creationInvite, type Invite } from "./invites.js";
import { decryptSecret, encryptSecret } from "../secrets.js";

export interface Team {
  id: string;
  name: string;
  role: UserRole;
  is_current: boolean;
  is_personal: boolean;
  member_count: number;
  project_count: number;
  created_at: string;
}

/** Resolve a session's selected team, or repair a legacy home reference when no session is supplied. */
export async function resolveActiveTeam(userId: string, sessionId?: string): Promise<{ org_id: string; role: UserRole }> {
  return inTransaction(async (client) => {
    if (!sessionId) return repairActiveTeam(client, userId);
    const current = await client.query<{ org_id: string; role: UserRole }>(
      `SELECT m.org_id, m.role FROM auth_sessions s
       JOIN team_memberships m ON m.user_id = s.user_id AND m.org_id = s.active_org_id AND m.is_active
       WHERE s.id = $1 AND s.user_id = $2`,
      [sessionId, userId],
    );
    if (current.rows[0]) return current.rows[0];
    const next = await personalTeam(client, userId);
    await client.query("UPDATE auth_sessions SET active_org_id = $2 WHERE id = $1 AND user_id = $3", [sessionId, next.org_id, userId]);
    return next;
  });
}

/** Moves the user to another active team (or a new personal one) unless their current team membership is still active. */
async function repairActiveTeam(client: pg.PoolClient, userId: string, excludeOrgId: string | null = null): Promise<{ org_id: string; role: UserRole }> {
  const current = await client.query<{ org_id: string; role: UserRole }>(
    `SELECT m.org_id, m.role FROM users u JOIN team_memberships m ON m.user_id = u.id AND m.org_id = u.org_id AND m.is_active
     WHERE u.id = $1 AND m.org_id IS DISTINCT FROM $2`,
    [userId, excludeOrgId],
  );
  if (current.rows[0]) return current.rows[0];
  const other = await client.query<{ org_id: string; role: UserRole }>(
    "SELECT org_id, role FROM team_memberships WHERE user_id = $1 AND is_active AND org_id IS DISTINCT FROM $2 ORDER BY created_at LIMIT 1",
    [userId, excludeOrgId],
  );
  const next = other.rows[0] ?? (await personalTeam(client, userId));
  await client.query("UPDATE users SET org_id = $2, role = $3 WHERE id = $1", [userId, next.org_id, next.role]);
  return next;
}

export async function personalTeam(client: Queryable, userId: string): Promise<{ org_id: string; role: UserRole }> {
  const user = await client.query<{ name: string | null; email: string }>("SELECT name, email FROM users WHERE id = $1 FOR UPDATE", [userId]);
  if (!user.rows[0]) throw notFound("User not found");
  const label = user.rows[0].name ?? user.rows[0].email;
  const org = await client.query<{ id: string }>(
    `INSERT INTO orgs (name, created_by_id, personal_owner_id) VALUES ($1, $2, $2)
     ON CONFLICT (personal_owner_id) DO UPDATE SET personal_owner_id = EXCLUDED.personal_owner_id RETURNING id`,
    [`${label}'s workspace`.slice(0, 200), userId],
  );
  await client.query(
    `INSERT INTO team_memberships (org_id, user_id, role) VALUES ($1, $2, 'super_admin')
     ON CONFLICT (org_id, user_id) DO UPDATE SET role = 'super_admin', is_active = true`,
    [org.rows[0].id, userId],
  );
  return { org_id: org.rows[0].id, role: "super_admin" };
}

export async function listMyTeams(user: AuthenticatedUser, db: Queryable = pool): Promise<Team[]> {
  const result = await db.query<{ id: string; name: string; role: UserRole; is_personal: boolean; member_count: number; project_count: number; created_at: Date }>(
    `SELECT o.id, o.name, m.role, o.created_at, (o.personal_owner_id = m.user_id) IS TRUE AS is_personal,
            (SELECT count(*)::int FROM team_memberships x WHERE x.org_id = o.id AND x.is_active) AS member_count,
            (SELECT count(*)::int FROM projects p WHERE p.org_id = o.id) AS project_count
     FROM team_memberships m JOIN orgs o ON o.id = m.org_id
     WHERE m.user_id = $1 AND m.is_active ORDER BY lower(o.name)`,
    [user.id],
  );
  return result.rows.map((row) => ({ ...row, is_current: row.id === user.org_id, created_at: row.created_at.toISOString() }));
}

function teamName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 100) throw badRequest("Team name must be 2-100 characters");
  return trimmed;
}

/** Account-level capability: create a team and select it for this session only. */
export async function createTeam(user: AuthenticatedUser, name: string): Promise<Team> {
  const clean = teamName(name);
  const orgId = await inTransaction(async (client) => {
    const org = await client.query<{ id: string }>("INSERT INTO orgs (name, created_by_id) VALUES ($1, $2) RETURNING id", [clean, user.id]);
    await client.query("INSERT INTO team_memberships (org_id, user_id, role, added_by_id) VALUES ($1, $2, 'super_admin', $2)", [org.rows[0].id, user.id]);
    await client.query("UPDATE auth_sessions SET active_org_id = $2 WHERE id = $1 AND user_id = $3", [user.session_id, org.rows[0].id, user.id]);
    await audit(org.rows[0].id, user.email, "team.create", { name: clean }, client);
    return org.rows[0].id;
  });
  const teams = await listMyTeams({ ...user, org_id: orgId, role: "super_admin" });
  return teams.find((team) => team.id === orgId)!;
}

export type SetupInvite = Invite & { invite_url: string; delivery: "not_sent" | "emailed" | "share_link" };

/** Idempotent team setup; recoverable invitation tokens are encrypted at rest. */
export async function createTeamSetup(
  user: AuthenticatedUser, input: { name: string; request_id: string; invitations: Array<{ email: string; role: UserRole }> },
): Promise<{ team: Team; invitations: SetupInvite[]; created: boolean }> {
  const name = teamName(input.name);
  const invitations = input.invitations.map((invite) => ({ email: invite.email.trim().toLowerCase(), role: invite.role }));
  if (new Set(invitations.map((i) => i.email)).size !== invitations.length) throw badRequest("Each invitation email must be unique");
  if (invitations.some((i) => i.email === user.email.toLowerCase())) throw badRequest("You are already the team Super admin");
  const legacyTokenFor = (email: string) => {
    const secret = settings.SECURITY_JWT_SECRET;
    if (!secret || Buffer.from(secret, "base64").length < 32) throw notConfigured("security.jwt_secret");
    return createHmac("sha256", Buffer.from(secret, "base64"))
      .update(`team-invite:${user.id}:${input.request_id}:${email}`).digest("base64url");
  };
  const hash = sha256(JSON.stringify({ name, invitations }));
  const result = await inTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`team-create:${user.id}:${input.request_id}`]);
    const previous = await client.query<{ org_id: string; input_hash: string }>(
      "SELECT org_id, input_hash FROM team_creation_requests WHERE user_id = $1 AND request_id = $2", [user.id, input.request_id],
    );
    if (previous.rows[0]) {
      if (previous.rows[0].input_hash !== hash) throw conflict("This creation request was already used with different details");
      const membership = await client.query("SELECT 1 FROM team_memberships WHERE org_id = $1 AND user_id = $2 AND is_active AND role = 'super_admin'", [previous.rows[0].org_id, user.id]);
      if (!membership.rowCount) throw forbidden("You are no longer a Super admin of this team");
      await client.query("UPDATE auth_sessions SET active_org_id = $2 WHERE id = $1 AND user_id = $3", [user.session_id, previous.rows[0].org_id, user.id]);
      return { orgId: previous.rows[0].org_id, created: false };
    }
    const org = await client.query<{ id: string }>("INSERT INTO orgs (name, created_by_id) VALUES ($1, $2) RETURNING id", [name, user.id]);
    const orgId = org.rows[0].id;
    await client.query("INSERT INTO team_memberships (org_id, user_id, role, added_by_id) VALUES ($1, $2, 'super_admin', $2)", [orgId, user.id]);
    await client.query("UPDATE auth_sessions SET active_org_id = $2 WHERE id = $1 AND user_id = $3", [user.session_id, orgId, user.id]);
    await client.query("INSERT INTO team_creation_requests (user_id, request_id, input_hash, org_id) VALUES ($1, $2, $3, $4)", [user.id, input.request_id, hash, orgId]);
    await audit(orgId, user.email, "team.create", { name }, client);
    for (const invite of invitations) {
      const token = randomToken();
      const created = await createInviteInTransaction(client, { ...user, org_id: orgId, role: "super_admin" }, invite, token);
      await client.query("INSERT INTO team_creation_invites (user_id, request_id, invite_id, token_ciphertext) VALUES ($1, $2, $3, $4)", [user.id, input.request_id, created.id, encryptSecret(token)]);
    }
    return { orgId, created: true };
  });
  const rows = await pool.query<{ invite_id: string; email: string; delivery: SetupInvite["delivery"]; token_ciphertext: string | null }>(
    `SELECT c.invite_id, i.email, c.delivery, c.token_ciphertext FROM team_creation_invites c JOIN org_invites i ON i.id = c.invite_id
     WHERE c.user_id = $1 AND c.request_id = $2 ORDER BY i.created_at, i.id`, [user.id, input.request_id],
  );
  const output = await Promise.all(rows.rows.map(async (row) => ({ ...await creationInvite(pool, row.invite_id, row.token_ciphertext ? decryptSecret(row.token_ciphertext) : legacyTokenFor(row.email)), delivery: row.delivery })));
  const teams = await listMyTeams({ ...user, org_id: result.orgId, role: "super_admin" });
  const team = teams.find((item) => item.id === result.orgId);
  if (!team) throw forbidden("You are no longer a member of this team");
  return { team, invitations: output, created: result.created };
}

export async function switchTeam(user: AuthenticatedUser, orgId: string): Promise<{ org_id: string; role: UserRole }> {
  return inTransaction(async (client) => {
    const membership = await client.query<{ role: UserRole }>(
      "SELECT role FROM team_memberships WHERE org_id = $1 AND user_id = $2 AND is_active",
      [orgId, user.id],
    );
    if (!membership.rows[0]) throw forbidden("You are not a member of that team");
    await client.query("UPDATE auth_sessions SET active_org_id = $2 WHERE id = $1 AND user_id = $3", [user.session_id, orgId, user.id]);
    await audit(orgId, user.email, "team.switch", { from_team_id: user.org_id }, client);
    return { org_id: orgId, role: membership.rows[0].role };
  });
}

export async function renameTeam(actor: AuthenticatedUser, name: string): Promise<{ id: string; name: string }> {
  const clean = teamName(name);
  const result = await pool.query<{ id: string; name: string; old: string }>(
    "UPDATE orgs o SET name = $2 FROM (SELECT name AS old FROM orgs WHERE id = $1) prev WHERE o.id = $1 RETURNING o.id, o.name, prev.old",
    [actor.org_id, clean],
  );
  if (!result.rows[0]) throw notFound("Team not found");
  await audit(actor.org_id, actor.email, "team.rename", { from: result.rows[0].old, to: clean });
  return { id: result.rows[0].id, name: result.rows[0].name };
}

/** Removes someone from the current team; the team must keep at least one active super admin. */
export async function removeMember(actor: AuthenticatedUser, memberId: string): Promise<void> {
  if (memberId === actor.id) throw conflict("You cannot remove yourself; ask another super admin");
  await inTransaction(async (client) => {
    const members = await client.query<{ user_id: string; role: UserRole; is_active: boolean; email: string }>(
      `SELECT m.user_id, m.role, m.is_active, u.email FROM team_memberships m JOIN users u ON u.id = m.user_id
       WHERE m.org_id = $1 ORDER BY m.user_id FOR UPDATE OF m`,
      [actor.org_id],
    );
    const target = members.rows.find((row) => row.user_id === memberId);
    if (!target) throw notFound("Member not found");
    const admins = members.rows.filter((row) => row.role === "super_admin" && row.is_active).length;
    if (target.role === "super_admin" && target.is_active && admins <= 1) throw conflict("The team must keep at least one active super admin");
    await client.query("DELETE FROM team_memberships WHERE org_id = $1 AND user_id = $2", [actor.org_id, memberId]);
    await audit(actor.org_id, actor.email, "team.member_remove", { user_id: memberId, email: target.email, role: target.role }, client);
  });
}

/**
 * Deletes the actor's current team with its projects, chats, runs and channels. Super admins only; the team name must be
 * typed to confirm. Every member (and anyone still pointing at it) is first moved to another of their teams, or a new
 * personal one, so no account and no GitHub / Jira connection is lost with it.
 */
export async function deleteTeam(actor: AuthenticatedUser, confirmName: string): Promise<{ deleted_team_id: string; current_team_id: string }> {
  if (actor.role !== "super_admin") throw forbidden("Only a Super admin can delete a team");
  return inTransaction(async (client) => {
    const team = await client.query<{ name: string; personal_owner_id: string | null }>("SELECT name, personal_owner_id FROM orgs WHERE id = $1 FOR UPDATE", [actor.org_id]);
    if (!team.rows[0]) throw notFound("Team not found");
    if (team.rows[0].personal_owner_id) throw conflict("Your personal workspace cannot be deleted as a team");
    if (team.rows[0].name.trim().toLowerCase() !== confirmName.trim().toLowerCase()) {
      throw badRequest(`Type the team name "${team.rows[0].name}" to confirm`);
    }
    const affected = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE org_id = $1 UNION SELECT user_id FROM team_memberships WHERE org_id = $1",
      [actor.org_id],
    );
    await client.query("DELETE FROM team_memberships WHERE org_id = $1", [actor.org_id]);
    let actorTeam = "";
    for (const { id } of affected.rows) {
      const next = await repairActiveTeam(client, id, actor.org_id);
      if (id === actor.id) actorTeam = next.org_id;
      await client.query("UPDATE auth_sessions SET active_org_id = $2 WHERE user_id = $1 AND active_org_id = $3", [id, next.org_id, actor.org_id]);
      // Connections belong to the person, not the team: keep them by moving them to the user's new current team.
      await client.query("UPDATE oauth_connections SET org_id = $2 WHERE user_id = $1 AND org_id = $3", [id, next.org_id, actor.org_id]);
    }
    await client.query("DELETE FROM orgs WHERE id = $1", [actor.org_id]);
    // Recorded under the actor's new current team, since the deleted team's log goes with it.
    await audit(actorTeam, actor.email, "team.delete", { team_id: actor.org_id, name: team.rows[0].name, members: affected.rowCount ?? 0 }, client);
    return { deleted_team_id: actor.org_id, current_team_id: actorTeam };
  });
}
