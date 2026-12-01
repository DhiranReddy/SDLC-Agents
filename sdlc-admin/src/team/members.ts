import { audit } from "../audit.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { badRequest, conflict, notFound } from "../errors.js";
import type { AuthenticatedUser, UserRole } from "../models.js";

export type SignInMethod = "google" | "github" | "password";

export interface Member {
  id: string;
  name: string | null;
  email: string;
  role: UserRole;
  picture_url: string | null;
  sign_in_methods: SignInMethod[];
  last_login_at: string | null;
  is_active: boolean;
  created_at: string;
}

export interface MemberChange {
  role?: UserRole;
  is_active?: boolean;
}

interface MemberRow {
  id: string;
  name: string | null;
  email: string;
  role: UserRole;
  picture_url: string | null;
  has_google: boolean;
  has_github: boolean;
  has_password: boolean;
  last_login_at: Date | null;
  is_active: boolean;
  created_at: Date;
}

const memberColumns = `u.id, u.name, u.email, m.role, u.picture_url, u.google_sub IS NOT NULL AND u.google_sub NOT LIKE 'dev:%' AS has_google,
  u.github_id IS NOT NULL AS has_github, u.password_hash IS NOT NULL AS has_password, u.last_login_at, m.is_active, m.created_at`;
const memberFrom = "team_memberships m JOIN users u ON u.id = m.user_id";

function toMember(row: MemberRow): Member {
  const methods: SignInMethod[] = [];
  if (row.has_google) methods.push("google");
  if (row.has_github) methods.push("github");
  if (row.has_password) methods.push("password");
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    picture_url: row.picture_url,
    sign_in_methods: methods,
    last_login_at: row.last_login_at?.toISOString() ?? null,
    is_active: row.is_active,
    created_at: row.created_at.toISOString(),
  };
}

export async function listMembers(orgId: string, db: Queryable = pool): Promise<Member[]> {
  const result = await db.query<MemberRow>(
    `SELECT ${memberColumns} FROM ${memberFrom} WHERE m.org_id = $1 ORDER BY m.is_active DESC, lower(COALESCE(u.name, u.email))`,
    [orgId],
  );
  return result.rows.map(toMember);
}

/**
 * Why a role/status change is not allowed, or null when it is.
 * Super admins cannot demote or deactivate themselves, and the team must keep at least one active super admin.
 */
export function memberChangeProblem(
  actorId: string,
  target: { id: string; role: UserRole; is_active: boolean },
  change: MemberChange,
  activeAdmins: number,
): string | null {
  const nextRole = change.role ?? target.role;
  const nextActive = change.is_active ?? target.is_active;
  if (target.id === actorId) {
    if (!nextActive) return "You cannot deactivate yourself";
    if (nextRole !== target.role) return "You cannot change your own role; ask another super admin";
  }
  const wasActiveAdmin = target.role === "super_admin" && target.is_active;
  const staysActiveAdmin = nextRole === "super_admin" && nextActive;
  if (wasActiveAdmin && !staysActiveAdmin && activeAdmins <= 1) {
    return "The team must keep at least one active super admin";
  }
  return null;
}

/** Changes a member's role or status in the actor's current team (deactivation applies to this team only). */
export async function updateMember(actor: AuthenticatedUser, memberId: string, change: MemberChange): Promise<Member> {
  if (change.role === undefined && change.is_active === undefined) throw badRequest("Nothing to change");
  return inTransaction(async (client) => {
    // Locking every membership of the team serialises concurrent changes, so the last-admin check cannot race.
    const members = await client.query<{ id: string; role: UserRole; is_active: boolean }>(
      "SELECT user_id AS id, role, is_active FROM team_memberships WHERE org_id = $1 ORDER BY user_id FOR UPDATE",
      [actor.org_id],
    );
    const target = members.rows.find((row) => row.id === memberId);
    if (!target) throw notFound("Member not found");
    const activeAdmins = members.rows.filter((row) => row.role === "super_admin" && row.is_active).length;
    const problem = memberChangeProblem(actor.id, target, change, activeAdmins);
    if (problem) throw conflict(problem);

    await client.query(
      "UPDATE team_memberships SET role = COALESCE($3, role), is_active = COALESCE($4, is_active) WHERE org_id = $1 AND user_id = $2",
      [actor.org_id, memberId, change.role ?? null, change.is_active ?? null],
    );
    // Keep the role mirror in sync when this is the member's current team.
    await client.query("UPDATE users SET role = COALESCE($3, role) WHERE id = $1 AND org_id = $2", [memberId, actor.org_id, change.role ?? null]);
    const updated = await client.query<MemberRow>(`SELECT ${memberColumns} FROM ${memberFrom} WHERE m.org_id = $1 AND m.user_id = $2`, [actor.org_id, memberId]);
    const row = updated.rows[0];
    if (change.role !== undefined && change.role !== target.role) {
      await audit(actor.org_id, actor.email, "team.member_role_change", { user_id: memberId, email: row.email, from: target.role, to: change.role }, client);
    }
    if (change.is_active !== undefined && change.is_active !== target.is_active) {
      await audit(actor.org_id, actor.email, change.is_active ? "team.member_reactivate" : "team.member_deactivate", { user_id: memberId, email: row.email }, client);
    }
    return toMember(row);
  });
}
