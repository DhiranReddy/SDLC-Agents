import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { audit } from "../audit.js";
import { completeGoogleLogin, googleAuthorizeUrl, safeRedirectPath, upsertGoogleUser } from "../auth/google.js";
import { authenticate, currentUser } from "../auth/middleware.js";
import { createSession, revokeAllSessions, revokeRefreshToken, revokeSession, rotateSession, type IssuedSession } from "../auth/sessions.js";
import { settings } from "../config.js";
import { listConnections } from "../connections/service.js";
import { pool } from "../db.js";
import { notFound } from "../errors.js";

export const REFRESH_COOKIE = "sdlc_refresh";
const TAG = "Authentication";

export const errorResponse = z.object({ detail: z.unknown() });
export const bearer = [{ bearerAuth: [] }];

const userOut = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string().nullable(),
  picture_url: z.string().nullable(),
  role: z.string(),
  org: z.object({ id: z.string().uuid(), name: z.string(), domain: z.string().nullable() }),
});

const tokenOut = z.object({
  access_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_at: z.string().describe("Access token expiry; call POST /auth/refresh shortly before it"),
  refresh_expires_at: z.string(),
  user: userOut,
});

async function loadUser(userId: string) {
  const result = await pool.query<{
    id: string; email: string; name: string | null; picture_url: string | null; role: string;
    org_id: string; org_name: string; org_domain: string | null;
  }>(
    `SELECT u.id, u.email, u.name, u.picture_url, u.role, o.id AS org_id, o.name AS org_name, o.domain AS org_domain
     FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (!row) throw notFound("User not found");
  return { id: row.id, email: row.email, name: row.name, picture_url: row.picture_url, role: row.role, org: { id: row.org_id, name: row.org_name, domain: row.org_domain } };
}

function setRefreshCookie(reply: FastifyReply, session: IssuedSession) {
  reply.setCookie(REFRESH_COOKIE, session.refresh_token, {
    httpOnly: true,
    secure: settings.ENVIRONMENT !== "development" || settings.SESSION_COOKIE_SAMESITE === "none",
    sameSite: settings.SESSION_COOKIE_SAMESITE,
    domain: settings.SESSION_COOKIE_DOMAIN,
    path: "/auth",
    expires: session.refresh_token_expires_at,
  });
}

function clearRefreshCookie(reply: FastifyReply) {
  reply.clearCookie(REFRESH_COOKIE, { path: "/auth", domain: settings.SESSION_COOKIE_DOMAIN });
}

async function tokenResponse(reply: FastifyReply, session: IssuedSession, userId: string) {
  setRefreshCookie(reply, session);
  return {
    access_token: session.access_token,
    token_type: "Bearer" as const,
    expires_at: session.access_token_expires_at.toISOString(),
    refresh_expires_at: session.refresh_token_expires_at.toISOString(),
    user: await loadUser(userId),
  };
}

const clientInfo = (request: FastifyRequest) => ({ user_agent: request.headers["user-agent"], ip: request.ip });

export async function authRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/auth/google/login", {
    schema: {
      tags: [TAG],
      summary: "Start Google sign-in (sign-up happens automatically on first sign-in)",
      description: "Redirects the browser to Google. After consent Google returns to /auth/google/callback, which sets the refresh cookie and redirects to the frontend.",
      querystring: z.object({ redirect_to: z.string().max(500).optional().describe("Frontend path to return to, e.g. /onboarding") }),
    },
  }, async (request, reply) => reply.redirect(await googleAuthorizeUrl(request.query.redirect_to)));

  app.get("/auth/google/callback", {
    schema: { hide: true, querystring: z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }) },
  }, async (request, reply) => {
    const frontend = new URL(settings.APP_FRONTEND_URL);
    if (request.query.error) {
      frontend.pathname = "/login";
      frontend.searchParams.set("error", request.query.error);
      return reply.redirect(frontend.toString());
    }
    try {
      const { profile, redirect_to } = await completeGoogleLogin(request.query.code, request.query.state);
      const user = await upsertGoogleUser(profile);
      const session = await createSession(user.id, clientInfo(request));
      setRefreshCookie(reply, session);
      await audit(null, profile.email, "user.login", { method: "google", new_user: user.is_new });
      // The frontend exchanges the refresh cookie for an access token with POST /auth/refresh.
      frontend.pathname = "/auth/callback";
      frontend.searchParams.set("redirect_to", safeRedirectPath(redirect_to));
      if (user.is_new) frontend.searchParams.set("new_user", "1");
      return reply.redirect(frontend.toString());
    } catch (error) {
      request.log.warn({ err: error }, "Google sign-in failed");
      frontend.pathname = "/login";
      frontend.searchParams.set("error", error instanceof Error ? error.message : "sign_in_failed");
      return reply.redirect(frontend.toString());
    }
  });

  app.post("/auth/refresh", {
    schema: {
      tags: [TAG],
      summary: "Get a new access token",
      description: "Uses the httpOnly refresh cookie (or refresh_token in the body for non-browser clients). The refresh token is rotated on every call; reusing an old one revokes the session.",
      body: z.object({ refresh_token: z.string().optional() }).optional(),
      response: { 200: tokenOut, 401: errorResponse },
    },
  }, async (request, reply) => {
    const token = request.cookies[REFRESH_COOKIE] ?? request.body?.refresh_token;
    try {
      const session = await rotateSession(token);
      const user = await pool.query<{ user_id: string }>("SELECT user_id FROM auth_sessions WHERE id = $1", [session.session_id]);
      return tokenResponse(reply, session, user.rows[0].user_id);
    } catch (error) {
      clearRefreshCookie(reply);
      throw error;
    }
  });

  app.post("/auth/logout", {
    schema: { tags: [TAG], summary: "Sign out of this device", response: { 204: z.null() } },
  }, async (request, reply) => {
    await revokeRefreshToken(request.cookies[REFRESH_COOKIE]);
    const header = request.headers.authorization;
    if (header) {
      await authenticate(request).then(() => revokeSession(currentUser(request).session_id)).catch(() => undefined);
    }
    clearRefreshCookie(reply);
    return reply.code(204).send(null);
  });

  app.post("/auth/logout-all", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "Sign out of every device", security: bearer, response: { 200: z.object({ revoked_sessions: z.number() }) } },
  }, async (request, reply) => {
    const user = currentUser(request);
    const revoked = await revokeAllSessions(user.id);
    await audit(user.org_id, user.email, "user.logout_all", { revoked });
    clearRefreshCookie(reply);
    return { revoked_sessions: revoked };
  });

  app.get("/auth/me", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Current user, organisation and connected accounts",
      security: bearer,
      response: {
        200: userOut.extend({
          connections: z.array(z.object({ provider: z.string(), account_name: z.string().nullable(), connected_at: z.string() })),
          session: z.object({ id: z.string().uuid(), access_ttl_minutes: z.number(), refresh_idle_days: z.number(), refresh_max_days: z.number() }),
        }),
      },
    },
  }, async (request) => {
    const user = currentUser(request);
    const connections = await listConnections(user.id);
    return {
      ...(await loadUser(user.id)),
      connections: connections.map(({ provider, account_name, connected_at }) => ({ provider, account_name, connected_at })),
      session: {
        id: user.session_id,
        access_ttl_minutes: settings.SESSION_ACCESS_TTL_MINUTES,
        refresh_idle_days: settings.SESSION_REFRESH_IDLE_DAYS,
        refresh_max_days: settings.SESSION_REFRESH_MAX_DAYS,
      },
    };
  });

  if (settings.ENVIRONMENT === "development" && settings.DEV_LOGIN_ENABLED) {
    app.post("/auth/dev-login", {
      schema: {
        tags: [TAG],
        summary: "Development only: sign in without Google",
        description: "Creates the user (org_admin of a 'Development' org) on first use. Disabled outside ENVIRONMENT=development. Paste the access_token into Authorize.",
        body: z.object({ email: z.string().email().default("dev@example.com"), name: z.string().max(200).optional() }),
        response: { 200: tokenOut },
      },
    }, async (request, reply) => {
      const email = request.body.email.toLowerCase();
      let user = await pool.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [email]);
      if (!user.rows[0]) {
        const org = await pool.query<{ id: string }>(
          "INSERT INTO orgs (name, domain) VALUES ('Development', 'dev.local') ON CONFLICT (domain) DO UPDATE SET name = EXCLUDED.name RETURNING id",
        );
        user = await pool.query<{ id: string }>(
          "INSERT INTO users (org_id, google_sub, email, name, role) VALUES ($1, $2, $3, $4, 'org_admin') RETURNING id",
          [org.rows[0].id, `dev:${email}`, email, request.body.name ?? email.split("@")[0]],
        );
      }
      return tokenResponse(reply, await createSession(user.rows[0].id, clientInfo(request)), user.rows[0].id);
    });
  }
}
