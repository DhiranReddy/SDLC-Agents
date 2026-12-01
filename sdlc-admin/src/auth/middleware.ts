import type { FastifyReply, FastifyRequest } from "fastify";
import { pool } from "../db.js";
import { forbidden, unauthorized } from "../errors.js";
import { roleLabels, type AuthenticatedUser, type UserRole } from "../models.js";
import { resolveActiveTeam } from "../team/teams.js";
import { verifyAccessToken } from "./tokens.js";

declare module "fastify" {
  interface FastifyRequest {
    user: AuthenticatedUser | null;
  }
}

/** Fastify preHandler: requires `Authorization: Bearer <access token>` for an active session. */
export async function authenticate(request: FastifyRequest): Promise<void> {
  const header = request.headers.authorization;
  const match = header ? /^Bearer\s+(.+)$/i.exec(header) : null;
  if (!match) throw unauthorized();
  const claims = await verifyAccessToken(match[1].trim());
  // Checked on every request so logout, deactivation and team removal take effect immediately.
  // The role is the user's role in the team they currently work in.
  const result = await pool.query<Omit<AuthenticatedUser, "role"> & { role: UserRole | null }>(
    `SELECT u.id, u.org_id, u.email, u.name, m.role, s.id AS session_id
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     LEFT JOIN team_memberships m ON m.user_id = u.id AND m.org_id = u.org_id AND m.is_active
     WHERE s.id = $1 AND u.id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active`,
    [claims.session_id, claims.user_id],
  );
  const row = result.rows[0];
  if (!row) throw unauthorized("Session has ended; sign in again");
  // Removed from the current team: move the user to another team (or a new personal one).
  const team = row.role ? { org_id: row.org_id, role: row.role } : await resolveActiveTeam(row.id);
  request.user = { ...row, ...team };
  // Activity tracking: when the session was last used (at most one write per minute per session).
  void pool.query("UPDATE auth_sessions SET last_used_at = now() WHERE id = $1 AND last_used_at < now() - interval '1 minute'", [row.session_id])
    .catch(() => undefined);
}

export function requireRole(roles: readonly UserRole[]) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    await authenticate(request);
    if (!request.user || !roles.includes(request.user.role)) {
      throw forbidden(`Only ${roles.map((role) => roleLabels[role]).join(" or ")} can do this; you are ${request.user ? roleLabels[request.user.role] : "not signed in"} in this team`);
    }
  };
}

export function currentUser(request: FastifyRequest): AuthenticatedUser {
  if (!request.user) throw unauthorized();
  return request.user;
}
