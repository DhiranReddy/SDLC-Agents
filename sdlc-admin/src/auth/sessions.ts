import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { unauthorized } from "../errors.js";
import { personalTeam } from "../team/teams.js";
import { randomToken, sha256, signAccessToken } from "./tokens.js";

export interface IssuedSession {
  session_id: string;
  access_token: string;
  access_token_expires_at: Date;
  refresh_token: string;
  refresh_token_expires_at: Date;
}

const DAY_MS = 86_400_000;

function idleExpiry(absolute: Date): Date {
  return new Date(Math.min(Date.now() + settings.SESSION_REFRESH_IDLE_DAYS * DAY_MS, absolute.getTime()));
}

export async function createSession(
  userId: string,
  client: { user_agent?: string; ip?: string },
  db: Queryable = pool,
): Promise<IssuedSession> {
  const refreshToken = randomToken();
  const absolute = new Date(Date.now() + settings.SESSION_REFRESH_MAX_DAYS * DAY_MS);
  const expires = idleExpiry(absolute);
  const team = await personalTeam(db, userId);
  const result = await db.query<{ id: string }>(
    `INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, absolute_expires_at, user_agent, ip, active_org_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [userId, sha256(refreshToken), expires, absolute, client.user_agent?.slice(0, 500) ?? null, client.ip ?? null, team.org_id],
  );
  await db.query("UPDATE users SET last_login_at = now() WHERE id = $1", [userId]);
  const access = await signAccessToken({ user_id: userId, session_id: result.rows[0].id });
  return {
    session_id: result.rows[0].id,
    access_token: access.token,
    access_token_expires_at: access.expires_at,
    refresh_token: refreshToken,
    refresh_token_expires_at: expires,
  };
}

/**
 * Exchanges a refresh token for a new access + refresh token pair (rotation).
 * Presenting an already-rotated token revokes the whole session, since it indicates theft.
 */
export async function rotateSession(refreshToken: string | undefined): Promise<IssuedSession> {
  if (!refreshToken) throw unauthorized("No refresh token; sign in again", "REFRESH_TOKEN_MISSING");
  const hash = sha256(refreshToken);
  const outcome = await inTransaction(async (client): Promise<IssuedSession | { error: string }> => {
    const current = await client.query<{ id: string; user_id: string; expires_at: Date; absolute_expires_at: Date; revoked_at: Date | null; is_active: boolean }>(
      `SELECT s.id, s.user_id, s.expires_at, s.absolute_expires_at, s.revoked_at, u.is_active
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.refresh_token_hash = $1 FOR UPDATE OF s`,
      [hash],
    );
    const session = current.rows[0];
    if (!session) {
      // Committed before the error is raised, so a stolen, already-rotated token kills the session.
      const reused = await client.query(
        `UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'refresh_token_reuse'
         WHERE previous_token_hash = $1 AND revoked_at IS NULL RETURNING id`,
        [hash],
      );
      return { error: reused.rowCount ? "Session was revoked for security reasons; sign in again" : "Session not found; sign in again" };
    }
    if (session.revoked_at || !session.is_active || session.expires_at.getTime() <= Date.now()) {
      return { error: "Session expired; sign in again" };
    }
    const nextToken = randomToken();
    const expires = idleExpiry(session.absolute_expires_at);
    await client.query(
      `UPDATE auth_sessions SET previous_token_hash = refresh_token_hash, refresh_token_hash = $2,
         expires_at = $3, last_used_at = now() WHERE id = $1`,
      [session.id, sha256(nextToken), expires],
    );
    const access = await signAccessToken({ user_id: session.user_id, session_id: session.id });
    return {
      session_id: session.id,
      access_token: access.token,
      access_token_expires_at: access.expires_at,
      refresh_token: nextToken,
      refresh_token_expires_at: expires,
    };
  });
  if ("error" in outcome) throw unauthorized(outcome.error);
  return outcome;
}

export async function revokeSession(sessionId: string, reason = "logout", db: Queryable = pool): Promise<void> {
  await db.query(
    "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL",
    [sessionId, reason],
  );
}

export async function revokeRefreshToken(refreshToken: string | undefined, db: Queryable = pool): Promise<void> {
  if (!refreshToken) return;
  await db.query(
    "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'logout' WHERE refresh_token_hash = $1 AND revoked_at IS NULL",
    [sha256(refreshToken)],
  );
}

export async function revokeAllSessions(userId: string, db: Queryable = pool): Promise<number> {
  const result = await db.query(
    "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'logout_all' WHERE user_id = $1 AND revoked_at IS NULL",
    [userId],
  );
  return result.rowCount ?? 0;
}
