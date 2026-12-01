import { pool, type Queryable } from "../db.js";
import { badRequest } from "../errors.js";
import { randomToken } from "./tokens.js";

const STATE_TTL_MINUTES = 10;

export interface OAuthState {
  purpose: string;
  user_id: string | null;
  code_verifier: string;
  nonce: string | null;
  redirect_to: string | null;
}

export async function createOAuthState(
  input: { purpose: string; user_id?: string | null; nonce?: boolean; redirect_to?: string | null },
  db: Queryable = pool,
): Promise<{ state: string; code_verifier: string; nonce: string | null }> {
  const state = randomToken(24);
  const codeVerifier = randomToken(48);
  const nonce = input.nonce ? randomToken(24) : null;
  await db.query("DELETE FROM oauth_states WHERE expires_at < now()");
  await db.query(
    `INSERT INTO oauth_states (state, purpose, user_id, code_verifier, nonce, redirect_to, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7))`,
    [state, input.purpose, input.user_id ?? null, codeVerifier, nonce, input.redirect_to ?? null, STATE_TTL_MINUTES],
  );
  return { state, code_verifier: codeVerifier, nonce };
}

/** Single use: the state row is deleted when consumed. */
export async function consumeOAuthState(state: string | undefined, purpose: string, db: Queryable = pool): Promise<OAuthState> {
  if (!state) throw badRequest("Missing OAuth state");
  const result = await db.query<OAuthState>(
    `DELETE FROM oauth_states WHERE state = $1 AND purpose = $2 AND expires_at > now()
     RETURNING purpose, user_id, code_verifier, nonce, redirect_to`,
    [state, purpose],
  );
  const row = result.rows[0];
  if (!row) throw badRequest("OAuth state is invalid or expired; start the sign-in again");
  return row;
}
