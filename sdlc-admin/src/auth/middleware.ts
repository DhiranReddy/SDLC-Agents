import type { FastifyReply, FastifyRequest } from "fastify";
import { pool } from "../db.js";
import { forbidden, unauthorized } from "../errors.js";
import type { AuthenticatedUser, UserRole } from "../models.js";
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
  // Checked on every request so logout and deactivation take effect immediately.
  const result = await pool.query<AuthenticatedUser>(
    `SELECT u.id, u.org_id, u.email, u.name, u.role, s.id AS session_id
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = $1 AND u.id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active`,
    [claims.session_id, claims.user_id],
  );
  if (!result.rows[0]) throw unauthorized("Session has ended; sign in again");
  request.user = result.rows[0];
}

export function requireRole(roles: readonly UserRole[]) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    await authenticate(request);
    if (!request.user || !roles.includes(request.user.role)) {
      throw forbidden(`This action needs one of the roles: ${roles.join(", ")}`);
    }
  };
}

export function currentUser(request: FastifyRequest): AuthenticatedUser {
  if (!request.user) throw unauthorized();
  return request.user;
}
