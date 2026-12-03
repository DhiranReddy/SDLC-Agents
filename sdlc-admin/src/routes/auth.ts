import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { audit } from "../audit.js";
import { completeGitHubLogin, githubAuthorizeUrl } from "../auth/github.js";
import { completeGoogleLogin, googleAuthorizeUrl, safeRedirectPath, upsertGoogleUser } from "../auth/google.js";
import { createPasswordUser, upsertOAuthUser } from "../auth/identities.js";
import { changePassword, requestPasswordReset, resetPassword, sendVerificationEmail, verifyEmail } from "../auth/account.js";
import { authenticate, currentUser } from "../auth/middleware.js";
import { PASSWORD_MAX_LENGTH, passwordProblem, verifyPassword } from "../auth/passwords.js";
import { hitRateLimit, resetRateLimit } from "../auth/rate-limit.js";
import { createSession, revokeAllSessions, revokeRefreshToken, revokeSession, rotateSession, type IssuedSession } from "../auth/sessions.js";
import { settings } from "../config.js";
import { isProviderConfigured } from "../connections/providers.js";
import { listConnections, saveConnection } from "../connections/service.js";
import { pool } from "../db.js";
import { AppError, notFound } from "../errors.js";
import { adminRoles, hasRole, memberRoles, pullRequestRoles, pushRoles, roleLabels, userRoles } from "../models.js";
import { listMyTeams, resolveActiveTeam } from "../team/teams.js";

export const REFRESH_COOKIE = "sdlc_refresh";
const TAG = "Authentication";

export const errorResponse = z.object({ detail: z.unknown(), code: z.string().optional(), request_id: z.string().optional() });
export const bearer = [{ bearerAuth: [] }];

const signInMethod = z.enum(["google", "github", "password"]);

const userOut = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string().nullable(),
  picture_url: z.string().nullable(),
  role: z.string(),
  email_verified: z.boolean(),
  account_role: z.literal("admin_user"),
  org: z.object({ id: z.string().uuid(), name: z.string(), domain: z.string().nullable(), is_personal: z.boolean() }),
  sign_in_methods: z.array(signInMethod),
});

const tokenOut = z.object({
  access_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_at: z.string().describe("Access token expiry; call POST /auth/refresh shortly before it"),
  refresh_expires_at: z.string(),
  user: userOut,
});

async function loadUser(userId: string, sessionId?: string) {
  const result = await pool.query<{
    id: string; email: string; name: string | null; picture_url: string | null; role: string; email_verified: boolean;
    org_id: string; org_name: string; org_domain: string | null; is_personal: boolean;
    has_google: boolean; has_github: boolean; has_password: boolean;
  }>(
    `SELECT u.id, u.email, u.name, u.picture_url, m.role, u.email_verified, o.id AS org_id, o.name AS org_name, o.domain AS org_domain,
            (o.personal_owner_id = u.id) IS TRUE AS is_personal,
            (u.google_sub IS NOT NULL AND u.google_sub NOT LIKE 'dev:%') AS has_google,
            u.github_id IS NOT NULL AS has_github, u.password_hash IS NOT NULL AS has_password
     FROM users u
     JOIN orgs o ON o.id = COALESCE((SELECT active_org_id FROM auth_sessions WHERE id = $2 AND user_id = u.id), u.org_id)
     JOIN team_memberships m ON m.org_id = o.id AND m.user_id = u.id AND m.is_active
     WHERE u.id = $1`,
    [userId, sessionId ?? null],
  );
  const row = result.rows[0];
  if (!row) throw notFound("User not found");
  const methods: Array<z.infer<typeof signInMethod>> = [];
  if (row.has_google) methods.push("google");
  if (row.has_github) methods.push("github");
  if (row.has_password) methods.push("password");
  return {
    id: row.id, email: row.email, name: row.name, picture_url: row.picture_url, role: row.role, email_verified: row.email_verified,
    account_role: "admin_user" as const,
    org: { id: row.org_id, name: row.org_name, domain: row.org_domain, is_personal: row.is_personal },
    sign_in_methods: methods,
  };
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
  await resolveActiveTeam(userId, session.session_id);
  setRefreshCookie(reply, session);
  return {
    access_token: session.access_token,
    token_type: "Bearer" as const,
    expires_at: session.access_token_expires_at.toISOString(),
    refresh_expires_at: session.refresh_token_expires_at.toISOString(),
    user: await loadUser(userId, session.session_id),
  };
}

const clientInfo = (request: FastifyRequest) => ({ user_agent: request.headers["user-agent"], ip: request.ip });

/** OAuth problems are shown on the frontend sign-in page instead of as raw JSON. */
function loginErrorRedirect(reply: FastifyReply, error: unknown, fallback = "sign_in_failed") {
  const frontend = new URL(settings.APP_FRONTEND_URL);
  frontend.pathname = "/login";
  frontend.searchParams.set("error", error instanceof Error ? error.message.slice(0, 300) : typeof error === "string" ? error : fallback);
  return reply.redirect(frontend.toString());
}

function signedInRedirect(reply: FastifyReply, redirectTo: string, isNew: boolean) {
  // The frontend exchanges the refresh cookie for an access token with POST /auth/refresh.
  const frontend = new URL(settings.APP_FRONTEND_URL);
  frontend.pathname = "/auth/callback";
  frontend.searchParams.set("redirect_to", safeRedirectPath(redirectTo));
  if (isNew) frontend.searchParams.set("new_user", "1");
  return reply.redirect(frontend.toString());
}

const oauthCallbackQuery = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});
const loginQuery = z.object({ redirect_to: z.string().max(500).optional().describe("Frontend path to return to, e.g. /onboarding") });

const emailField = z.string().trim().toLowerCase().email("Enter a valid email address").max(320);
const ATTEMPT_LIMIT = 10;
const ATTEMPT_WINDOW_MS = 15 * 60_000;

/** Counts an attempt against every key (shared across API instances); 429 when any is over the limit. */
async function throttle(keys: string[], message = "Too many attempts."): Promise<void> {
  const waits = await Promise.all(keys.map((key) => hitRateLimit(key, ATTEMPT_LIMIT, ATTEMPT_WINDOW_MS)));
  const wait = Math.max(0, ...waits);
  if (wait) throw new AppError(429, `${message} Try again in ${Math.ceil(wait / 60)} minute(s).`);
}

export async function authRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  const onboardingStep = z.enum(["source", "jira", "team", "complete"]);
  app.get("/auth/onboarding", {
    preHandler: authenticate,
    schema: { tags: [TAG], security: bearer, response: { 200: z.object({ step: onboardingStep }) } },
  }, async (request) => {
    const result = await pool.query<{ onboarding_step: z.infer<typeof onboardingStep> }>(
      "SELECT onboarding_step FROM users WHERE id = $1", [currentUser(request).id],
    );
    return { step: result.rows[0].onboarding_step };
  });
  app.patch("/auth/onboarding", {
    preHandler: authenticate,
    schema: { tags: [TAG], security: bearer, body: z.object({ step: onboardingStep }), response: { 200: z.object({ step: onboardingStep }) } },
  }, async (request) => {
    const result = await pool.query<{ onboarding_step: z.infer<typeof onboardingStep> }>(
      "UPDATE users SET onboarding_step = $2 WHERE id = $1 RETURNING onboarding_step", [currentUser(request).id, request.body.step],
    );
    return { step: result.rows[0].onboarding_step };
  });

  app.get("/auth/providers", {
    schema: {
      tags: [TAG],
      summary: "Sign-in methods this server offers",
      response: { 200: z.object({ google: z.boolean(), github: z.boolean(), password: z.boolean(), dev_login: z.boolean() }) },
    },
  }, async () => ({
    google: Boolean(settings.GOOGLE_CLIENT_ID && settings.GOOGLE_CLIENT_SECRET),
    github: isProviderConfigured("github"),
    password: true,
    dev_login: settings.ENVIRONMENT === "development" && settings.DEV_LOGIN_ENABLED,
  }));

  app.get("/auth/google/login", {
    schema: {
      tags: [TAG],
      summary: "Start Google sign-in (sign-up happens automatically on first sign-in)",
      description: "Redirects the browser to Google. After consent Google returns to /auth/google/callback, which sets the refresh cookie and redirects to the frontend.",
      querystring: loginQuery,
    },
  }, async (request, reply) => {
    try {
      return reply.redirect(await googleAuthorizeUrl(request.query.redirect_to));
    } catch (error) {
      return loginErrorRedirect(reply, error);
    }
  });

  app.get("/auth/google/callback", {
    schema: { hide: true, querystring: oauthCallbackQuery },
  }, async (request, reply) => {
    if (request.query.error) return loginErrorRedirect(reply, request.query.error_description ?? request.query.error);
    try {
      const { profile, redirect_to } = await completeGoogleLogin(request.query.code, request.query.state);
      const user = await upsertGoogleUser(profile);
      setRefreshCookie(reply, await createSession(user.id, clientInfo(request)));
      await audit(null, profile.email, "user.login", { method: "google", new_user: user.is_new });
      return signedInRedirect(reply, redirect_to, user.is_new);
    } catch (error) {
      request.log.warn({ err: error }, "Google sign-in failed");
      return loginErrorRedirect(reply, error);
    }
  });

  app.get("/auth/github/login", {
    schema: {
      tags: [TAG],
      summary: "Start GitHub sign-in (also connects GitHub so your repositories are ready for onboarding)",
      description: "Redirects the browser to GitHub. The granted token is stored as the user's GitHub connection, so public and private repositories can be listed right away.",
      querystring: loginQuery,
    },
  }, async (request, reply) => {
    try {
      return reply.redirect(await githubAuthorizeUrl(request.query.redirect_to));
    } catch (error) {
      return loginErrorRedirect(reply, error);
    }
  });

  app.get("/auth/github/callback", {
    schema: { hide: true, querystring: oauthCallbackQuery },
  }, async (request, reply) => {
    if (request.query.error) return loginErrorRedirect(reply, request.query.error_description ?? request.query.error);
    try {
      const login = await completeGitHubLogin(request.query.code, request.query.state);
      const user = await upsertOAuthUser(login.identity);
      const owner = await pool.query<{ id: string; org_id: string; email: string }>("SELECT id, org_id, email FROM users WHERE id = $1", [user.id]);
      await saveConnection(owner.rows[0], "github", login.tokens, login.profile, { keepExisting: true });
      setRefreshCookie(reply, await createSession(user.id, clientInfo(request)));
      await audit(owner.rows[0].org_id, login.identity.email, "user.login", { method: "github", new_user: user.is_new });
      return signedInRedirect(reply, login.redirect_to, user.is_new);
    } catch (error) {
      request.log.warn({ err: error }, "GitHub sign-in failed");
      return loginErrorRedirect(reply, error);
    }
  });

  app.post("/auth/signup", {
    schema: {
      tags: [TAG],
      summary: "Create an account with email and password",
      description: "Creates a personal workspace and emails a verification link. Until the email is verified, a later Google or GitHub sign-in with the same address creates a separate verified account rather than merging into this one; once verified, those sign-ins are linked to this account.",
      body: z.object({
        name: z.string().trim().min(1, "Enter your name").max(200),
        email: emailField,
        password: z.string().max(PASSWORD_MAX_LENGTH),
      }),
      response: { 201: tokenOut, 400: errorResponse, 409: errorResponse, 429: errorResponse },
    },
  }, async (request, reply) => {
    const { name, email, password } = request.body;
    const problem = passwordProblem(password, email);
    if (problem) throw new AppError(400, problem);
    await throttle([`signup:${request.ip}`]);
    const user = await createPasswordUser({ name, email, password });
    await audit(null, email, "user.login", { method: "password", new_user: true });
    sendVerificationEmail(user.id, request.log).catch((error: unknown) => request.log.warn({ err: error }, "Verification email failed"));
    return reply.code(201).send(await tokenResponse(reply, await createSession(user.id, clientInfo(request)), user.id));
  });

  app.post("/auth/login", {
    schema: {
      tags: [TAG],
      summary: "Sign in with email and password",
      body: z.object({ email: emailField, password: z.string().min(1, "Enter your password").max(PASSWORD_MAX_LENGTH) }),
      response: { 200: tokenOut, 401: errorResponse, 403: errorResponse, 429: errorResponse },
    },
  }, async (request, reply) => {
    const { email, password } = request.body;
    const keys = [`login:ip:${request.ip}`, `login:email:${email}`];
    await throttle(keys, "Too many sign-in attempts.");
    const result = await pool.query<{ id: string; is_active: boolean; password_hash: string | null; has_oauth: boolean }>(
      `SELECT id, is_active, password_hash, (google_sub IS NOT NULL OR github_id IS NOT NULL) AS has_oauth
       FROM users WHERE lower(email) = $1`,
      [email],
    );
    const row = result.rows[0];
    const valid = await verifyPassword(password, row?.password_hash);
    if (row && !row.password_hash && row.has_oauth) {
      throw new AppError(401, "This account uses Google or GitHub sign-in. Continue with one of those instead.");
    }
    if (!row || !valid) throw new AppError(401, "Incorrect email or password");
    if (!row.is_active) throw new AppError(403, "Your account has been deactivated");
    for (const key of keys) await resetRateLimit(key);
    await audit(null, email, "user.login", { method: "password", new_user: false });
    return tokenResponse(reply, await createSession(row.id, clientInfo(request)), row.id);
  });

  app.post("/auth/verify-email", {
    schema: {
      tags: [TAG],
      summary: "Confirm an email address with the emailed link's token",
      description: "Single use; links expire after 24 hours. A verified address lets later Google or GitHub sign-ins with the same email link to this account.",
      body: z.object({ token: z.string().min(1).max(200) }),
      response: { 204: z.null(), 400: errorResponse, 429: errorResponse },
    },
  }, async (request, reply) => {
    await throttle([`verify:ip:${request.ip}`]);
    await verifyEmail(request.body.token);
    return reply.code(204).send(null);
  });

  app.post("/auth/verify-email/resend", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Email a new verification link",
      security: bearer,
      response: { 204: z.null(), 400: errorResponse, 429: errorResponse },
    },
  }, async (request, reply) => {
    const user = currentUser(request);
    await throttle([`resend:${user.id}`]);
    await sendVerificationEmail(user.id, request.log);
    return reply.code(204).send(null);
  });

  app.post("/auth/password/forgot", {
    schema: {
      tags: [TAG],
      summary: "Email a password reset link",
      description: "Always returns 204, whether or not an account exists for the address. Links expire after 1 hour.",
      body: z.object({ email: emailField }),
      response: { 204: z.null(), 429: errorResponse },
    },
  }, async (request, reply) => {
    const { email } = request.body;
    await throttle([`forgot:ip:${request.ip}`, `forgot:email:${email}`]);
    // Not awaited, so the response time does not reveal whether the account exists.
    requestPasswordReset(email, request.log).catch((error: unknown) => request.log.warn({ err: error }, "Password reset email failed"));
    return reply.code(204).send(null);
  });

  app.post("/auth/password/reset", {
    schema: {
      tags: [TAG],
      summary: "Set a new password with the emailed reset token",
      description: "Also works for accounts that only used Google or GitHub. Signs the user out of every device and marks the email as verified.",
      body: z.object({ token: z.string().min(1).max(200), password: z.string().max(PASSWORD_MAX_LENGTH) }),
      response: { 204: z.null(), 400: errorResponse, 429: errorResponse },
    },
  }, async (request, reply) => {
    await throttle([`reset:ip:${request.ip}`]);
    await resetPassword(request.body.token, request.body.password);
    return reply.code(204).send(null);
  });

  app.post("/auth/password/change", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Set or change your password",
      description: "current_password is required when the account already has a password. Other devices are signed out.",
      security: bearer,
      body: z.object({
        current_password: z.string().max(PASSWORD_MAX_LENGTH).optional(),
        new_password: z.string().max(PASSWORD_MAX_LENGTH),
      }),
      response: { 204: z.null(), 400: errorResponse, 429: errorResponse },
    },
  }, async (request, reply) => {
    const user = currentUser(request);
    await throttle([`password-change:${user.id}`]);
    await changePassword(user, request.body.current_password || undefined, request.body.new_password);
    return reply.code(204).send(null);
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
          role_label: z.string(),
          permissions: z.object({
            create_team: z.boolean(), manage_team: z.boolean(), onboard_projects: z.boolean(), start_fix: z.boolean(), push_branch: z.boolean(),
            raise_pr: z.boolean(), close_pr: z.boolean(), view_activity: z.boolean(),
          }),
          teams: z.array(z.object({
            id: z.string().uuid(), name: z.string(), role: z.enum(userRoles), is_current: z.boolean(), is_personal: z.boolean(),
            member_count: z.number(), project_count: z.number(), created_at: z.string(),
          })),
        }),
      },
    },
  }, async (request) => {
    const user = currentUser(request);
    const [connections, teams] = await Promise.all([listConnections(user.id), listMyTeams(user)]);
    const admin = hasRole(user.role, adminRoles);
    const profile = await loadUser(user.id, user.session_id);
    return {
      ...profile,
      role: user.role,
      role_label: profile.org.is_personal ? "Admin user" : roleLabels[user.role],
      permissions: {
        create_team: true,
        manage_team: admin && !profile.org.is_personal,
        onboard_projects: admin,
        start_fix: hasRole(user.role, memberRoles),
        push_branch: hasRole(user.role, pushRoles),
        raise_pr: hasRole(user.role, pullRequestRoles),
        close_pr: hasRole(user.role, pullRequestRoles),
        view_activity: admin,
      },
      teams,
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
        description: "Creates a personal workspace on first use. Disabled outside ENVIRONMENT=development. Paste the access_token into Authorize.",
        body: z.object({ email: z.string().email().default("dev@example.com"), name: z.string().max(200).optional() }),
        response: { 200: tokenOut },
      },
    }, async (request, reply) => {
      const email = request.body.email.toLowerCase();
      const user = await pool.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [email]);
      let userId = user.rows[0]?.id;
      if (!userId) {
        const created = await upsertOAuthUser({
          kind: "google", subject: `dev:${email}`, email, name: request.body.name ?? email.split("@")[0],
          picture: null, hosted_domain: null,
        });
        userId = created.id;
      }
      return tokenResponse(reply, await createSession(userId, clientInfo(request)), userId);
    });
  }
}
