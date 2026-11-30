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

const memberColumns = `id, name, email, role, picture_url, google_sub IS NOT NULL AS has_google, github_id IS NOT NULL AS has_github,
  password_hash IS NOT NULL AS has_password, last_login_at, is_active, created_at`;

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
    `SELECT ${memberColumns} FROM users WHERE org_id = $1 ORDER BY is_active DESC, lower(COALESCE(name, email))`,
    [orgId],
  );
  return result.rows.map(toMember);
}

/**
 * Why a role/status change is not allowed, or null when it is.
 * Admins cannot demote or deactivate themselves, and the org must keep at least one active org_admin.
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
    if (!nextActive) return "You cannot deactivate your own account";
    if (nextRole !== target.role) return "You cannot change your own role; ask another admin";
  }
  const wasActiveAdmin = target.role === "org_admin" && target.is_active;
  const staysActiveAdmin = nextRole === "org_admin" && nextActive;
  if (wasActiveAdmin && !staysActiveAdmin && activeAdmins <= 1) {
    return "The workspace must keep at least one active org admin";
  }
  return null;
}

export async function updateMember(actor: AuthenticatedUser, memberId: string, change: MemberChange): Promise<Member> {
  if (change.role === undefined && change.is_active === undefined) throw badRequest("Nothing to change");
  return inTransaction(async (client) => {
    // Locking every member of the org serialises concurrent changes, so the last-admin check cannot race.
    const members = await client.query<{ id: string; role: UserRole; is_active: boolean }>(
      "SELECT id, role, is_active FROM users WHERE org_id = $1 ORDER BY id FOR UPDATE",
      [actor.org_id],
    );
    const target = members.rows.find((row) => row.id === memberId);
    if (!target) throw notFound("Member not found");
    const activeAdmins = members.rows.filter((row) => row.role === "org_admin" && row.is_active).length;
    const problem = memberChangeProblem(actor.id, target, change, activeAdmins);
    if (problem) throw conflict(problem);

    const updated = await client.query<MemberRow>(
      `UPDATE users SET role = COALESCE($2, role), is_active = COALESCE($3, is_active)
       WHERE id = $1 RETURNING ${memberColumns}`,
      [memberId, change.role ?? null, change.is_active ?? null],
    );
    const row = updated.rows[0];
    let revokedSessions = 0;
    if (target.is_active && change.is_active === false) {
      const revoked = await client.query(
        "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'deactivated' WHERE user_id = $1 AND revoked_at IS NULL",
        [memberId],
      );
      revokedSessions = revoked.rowCount ?? 0;
    }
    if (change.role !== undefined && change.role !== target.role) {
      await audit(actor.org_id, actor.email, "team.member_role_change", { user_id: memberId, email: row.email, from: target.role, to: change.role }, client);
    }
    if (change.is_active !== undefined && change.is_active !== target.is_active) {
      await audit(actor.org_id, actor.email, change.is_active ? "team.member_reactivate" : "team.member_deactivate",
        { user_id: memberId, email: row.email, ...(change.is_active ? {} : { revoked_sessions: revokedSessions }) }, client);
    }
    return toMember(row);
  });
}
