import { createRemoteJWKSet, jwtVerify } from "jose";
import { audit } from "../audit.js";
import { settings } from "../config.js";
import { inTransaction } from "../db.js";
import { AppError, notConfigured } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import { consumeOAuthState, createOAuthState } from "./oauth-state.js";
import { pkceChallenge } from "./tokens.js";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export const googleRedirectUri = () => `${settings.APP_PUBLIC_URL}/auth/google/callback`;

function credentials() {
  if (!settings.GOOGLE_CLIENT_ID || !settings.GOOGLE_CLIENT_SECRET) throw notConfigured("google.client_id / google.client_secret");
  return { clientId: settings.GOOGLE_CLIENT_ID, clientSecret: settings.GOOGLE_CLIENT_SECRET };
}

/** Only paths on the frontend are accepted, so the login cannot be used as an open redirect. */
export function safeRedirectPath(value: string | undefined): string {
  return value && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") ? value : "/";
}

export async function googleAuthorizeUrl(redirectTo?: string): Promise<string> {
  const { clientId } = credentials();
  const { state, code_verifier, nonce } = await createOAuthState({ purpose: "login", nonce: true, redirect_to: safeRedirectPath(redirectTo) });
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: googleRedirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce: nonce ?? "",
    code_challenge: pkceChallenge(code_verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return url.toString();
}

export interface GoogleProfile {
  sub: string;
  email: string;
  name: string | null;
  picture: string | null;
  /** Google Workspace domain; absent for personal accounts. */
  hosted_domain: string | null;
}

export async function completeGoogleLogin(
  code: string | undefined,
  stateValue: string | undefined,
  fetchImpl?: FetchLike,
): Promise<{ profile: GoogleProfile; redirect_to: string }> {
  if (!code) throw new AppError(400, "Google did not return an authorization code");
  const { clientId, clientSecret } = credentials();
  const state = await consumeOAuthState(stateValue, "login");
  const tokens = await requestJson<{ id_token?: string }>("Google", "complete sign-in", TOKEN_URL, {
    form: {
      grant_type: "authorization_code",
      code,
      redirect_uri: googleRedirectUri(),
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: state.code_verifier,
    },
    fetchImpl,
  });
  if (!tokens.id_token) throw new AppError(502, "Google did not return an ID token");
  const { payload } = await jwtVerify(tokens.id_token, googleKeys, {
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: clientId,
  }).catch(() => {
    throw new AppError(401, "Google ID token could not be verified");
  });
  if (payload.nonce !== state.nonce) throw new AppError(401, "Google sign-in nonce mismatch");
  if (payload.email_verified !== true || typeof payload.email !== "string" || typeof payload.sub !== "string") {
    throw new AppError(403, "Your Google account email is not verified");
  }
  return {
    profile: {
      sub: payload.sub,
      email: payload.email.toLowerCase(),
      name: typeof payload.name === "string" ? payload.name : null,
      picture: typeof payload.picture === "string" ? payload.picture : null,
      hosted_domain: typeof payload.hd === "string" ? payload.hd.toLowerCase() : null,
    },
    redirect_to: state.redirect_to ?? "/",
  };
}

/**
 * Sign-in and sign-up in one step. A new user joins the org for their Google Workspace domain
 * (created on first sign-in, first user becomes org_admin); personal accounts get their own org.
 */
export async function upsertGoogleUser(profile: GoogleProfile): Promise<{ id: string; is_new: boolean }> {
  return inTransaction(async (client) => {
    const existing = await client.query<{ id: string; is_active: boolean }>(
      `UPDATE users SET email = $2, name = COALESCE($3, name), picture_url = $4
       WHERE google_sub = $1 RETURNING id, is_active`,
      [profile.sub, profile.email, profile.name, profile.picture],
    );
    if (existing.rows[0]) {
      if (!existing.rows[0].is_active) throw new AppError(403, "Your account has been deactivated");
      return { id: existing.rows[0].id, is_new: false };
    }
    const sameEmail = await client.query("SELECT 1 FROM users WHERE email = $1", [profile.email]);
    if (sameEmail.rowCount) throw new AppError(409, "This email is already linked to a different Google account");

    let orgId: string;
    let role = "developer";
    if (profile.hosted_domain) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`org-domain:${profile.hosted_domain}`]);
      const org = await client.query<{ id: string }>("SELECT id FROM orgs WHERE domain = $1", [profile.hosted_domain]);
      if (org.rows[0]) {
        orgId = org.rows[0].id;
      } else {
        orgId = (await client.query<{ id: string }>(
          "INSERT INTO orgs (name, domain) VALUES ($1, $1) RETURNING id",
          [profile.hosted_domain],
        )).rows[0].id;
        role = "org_admin";
      }
    } else {
      orgId = (await client.query<{ id: string }>(
        "INSERT INTO orgs (name) VALUES ($1) RETURNING id",
        [profile.name ?? profile.email],
      )).rows[0].id;
      role = "org_admin";
    }
    const created = await client.query<{ id: string }>(
      `INSERT INTO users (org_id, google_sub, email, name, picture_url, role)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [orgId, profile.sub, profile.email, profile.name, profile.picture, role],
    );
    await audit(orgId, profile.email, "user.signup", { role }, client);
    return { id: created.rows[0].id, is_new: true };
  });
}
