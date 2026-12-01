import { audit } from "../audit.js";
import { createOAuthState, consumeOAuthState } from "../auth/oauth-state.js";
import { pkceChallenge } from "../auth/tokens.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { AppError, badRequest, notFound } from "../errors.js";
import type { FetchLike } from "../http.js";
import type { AuthenticatedUser } from "../models.js";
import { decryptSecret, encryptSecret } from "../secrets.js";
import {
  buildAuthorizeUrl,
  exchangeCode,
  fetchProfile,
  providerLabel,
  refreshTokens,
  type AccountProfile,
  type ConnectionProvider,
  type TokenSet,
} from "./providers.js";

const REFRESH_MARGIN_MS = 2 * 60_000;

export interface ConnectionSummary {
  id: string;
  provider: ConnectionProvider;
  account_name: string | null;
  scopes: string | null;
  metadata: Record<string, unknown>;
  connected_at: string;
}

export async function startConnection(user: AuthenticatedUser, provider: ConnectionProvider, redirectTo?: string) {
  const { state, code_verifier } = await createOAuthState({
    purpose: `connect:${provider}`,
    user_id: user.id,
    redirect_to: redirectTo,
  });
  return { authorize_url: buildAuthorizeUrl(provider, state, pkceChallenge(code_verifier)) };
}

/** OAuth callback: the state row identifies the user, since the browser redirect carries no bearer token. */
export async function completeConnection(
  provider: ConnectionProvider,
  code: string | undefined,
  stateValue: string | undefined,
  fetchImpl?: FetchLike,
): Promise<{ redirect_to: string | null }> {
  const state = await consumeOAuthState(stateValue, `connect:${provider}`);
  try {
    if (!code) throw badRequest(`${providerLabel(provider)} did not return an authorization code`);
    if (!state.user_id) throw badRequest("OAuth state has no user");
    const user = await pool.query<{ id: string; org_id: string; email: string }>(
      "SELECT id, org_id, email FROM users WHERE id = $1 AND is_active",
      [state.user_id],
    );
    const owner = user.rows[0];
    if (!owner) throw badRequest("User no longer exists");

    const tokens = await exchangeCode(provider, code, state.code_verifier, fetchImpl);
    const profile = await fetchProfile(provider, tokens.access_token, fetchImpl);
    await saveConnection(owner, provider, tokens, profile);
    return { redirect_to: state.redirect_to };
  } catch (error) {
    // Lets the callback send the user back to the page they started from.
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { redirect_to: state.redirect_to });
  }
}

/**
 * Stores (or refreshes) a user's connection. With `keepExisting`, a connection to a different
 * account of the same provider is left untouched.
 */
export async function saveConnection(
  owner: { id: string; org_id: string; email: string },
  provider: ConnectionProvider,
  tokens: TokenSet,
  profile: AccountProfile,
  options: { keepExisting?: boolean } = {},
): Promise<void> {
  await pool.query(
    `INSERT INTO oauth_connections (org_id, user_id, provider, account_id, account_name, access_token_ciphertext,
       refresh_token_ciphertext, token_expires_at, scopes, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (user_id, provider) DO UPDATE SET
       account_id = EXCLUDED.account_id, account_name = EXCLUDED.account_name,
       access_token_ciphertext = EXCLUDED.access_token_ciphertext,
       refresh_token_ciphertext = EXCLUDED.refresh_token_ciphertext,
       token_expires_at = EXCLUDED.token_expires_at, scopes = EXCLUDED.scopes,
       metadata = EXCLUDED.metadata, updated_at = now()
     ${options.keepExisting ? "WHERE oauth_connections.account_id = EXCLUDED.account_id" : ""}`,
    [owner.org_id, owner.id, provider, profile.account_id, profile.account_name, encryptSecret(tokens.access_token),
      tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null, tokens.expires_at, tokens.scope,
      JSON.stringify(profile.metadata)],
  );
  await audit(owner.org_id, owner.email, "connection.connect", { provider, account: profile.account_name });
}

export async function listConnections(userId: string): Promise<ConnectionSummary[]> {
  const result = await pool.query<{
    id: string;
    provider: ConnectionProvider;
    account_name: string | null;
    scopes: string | null;
    metadata: Record<string, unknown>;
    updated_at: Date;
  }>(
    "SELECT id, provider, account_name, scopes, metadata, updated_at FROM oauth_connections WHERE user_id = $1 ORDER BY provider",
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    account_name: row.account_name,
    scopes: row.scopes,
    metadata: row.metadata,
    connected_at: row.updated_at.toISOString(),
  }));
}

export async function deleteConnection(user: AuthenticatedUser, provider: ConnectionProvider): Promise<void> {
  const result = await pool.query("DELETE FROM oauth_connections WHERE user_id = $1 AND provider = $2", [user.id, provider]);
  if (!result.rowCount) throw notFound(`No ${providerLabel(provider)} connection`);
  await audit(user.org_id, user.email, "connection.disconnect", { provider });
}

export async function getUserConnection(userId: string, provider: ConnectionProvider, db: Queryable = pool) {
  const result = await db.query<{ id: string; metadata: Record<string, unknown> }>(
    "SELECT id, metadata FROM oauth_connections WHERE user_id = $1 AND provider = $2",
    [userId, provider],
  );
  const row = result.rows[0];
  if (!row) {
    throw new AppError(412, `Connect your ${providerLabel(provider)} account first (GET /connections/${provider}/authorize)`);
  }
  return row;
}

/** Returns a valid access token for a stored connection, refreshing (and rotating) it when close to expiry. */
export async function getAccessToken(connectionId: string | null, fetchImpl?: FetchLike): Promise<{ token: string; provider: ConnectionProvider }> {
  if (!connectionId) throw new AppError(412, "The account that connected this integration has disconnected; reconnect it");
  return inTransaction(async (client) => {
    const result = await client.query<{
      provider: ConnectionProvider;
      access_token_ciphertext: string;
      refresh_token_ciphertext: string | null;
      token_expires_at: Date | null;
    }>(
      `SELECT provider, access_token_ciphertext, refresh_token_ciphertext, token_expires_at
       FROM oauth_connections WHERE id = $1 FOR UPDATE`,
      [connectionId],
    );
    const row = result.rows[0];
    if (!row) throw new AppError(412, "The connected account no longer exists; reconnect it");
    const fresh = !row.token_expires_at || row.token_expires_at.getTime() - Date.now() > REFRESH_MARGIN_MS;
    if (fresh) return { token: decryptSecret(row.access_token_ciphertext), provider: row.provider };
    if (!row.refresh_token_ciphertext) {
      throw new AppError(412, `${providerLabel(row.provider)} access has expired; reconnect the account`);
    }
    const tokens = await refreshTokens(row.provider, decryptSecret(row.refresh_token_ciphertext), fetchImpl).catch((error: unknown) => {
      throw new AppError(412, `${providerLabel(row.provider)} access could not be refreshed; reconnect the account (${error instanceof Error ? error.message : String(error)})`);
    });
    await client.query(
      `UPDATE oauth_connections SET access_token_ciphertext = $2,
         refresh_token_ciphertext = COALESCE($3, refresh_token_ciphertext), token_expires_at = $4, updated_at = now()
       WHERE id = $1`,
      [connectionId, encryptSecret(tokens.access_token), tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null, tokens.expires_at],
    );
    return { token: tokens.access_token, provider: row.provider };
  });
}
