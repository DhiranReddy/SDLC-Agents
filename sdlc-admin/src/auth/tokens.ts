import { createHash, randomBytes } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { settings } from "../config.js";
import { notConfigured, unauthorized } from "../errors.js";

const ISSUER = "sdlc-agent";
const AUDIENCE = "sdlc-agent-api";

function jwtKey(secret = settings.SECURITY_JWT_SECRET): Uint8Array {
  if (!secret) throw notConfigured("security.jwt_secret");
  const key = Buffer.from(secret, "base64");
  if (key.length < 32) throw notConfigured("security.jwt_secret (32+ random bytes, base64)");
  return key;
}

export interface AccessClaims {
  user_id: string;
  session_id: string;
}

export async function signAccessToken(claims: AccessClaims, ttlMinutes = settings.SESSION_ACCESS_TTL_MINUTES, secret?: string) {
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
  const token = await new SignJWT({ sid: claims.session_id })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.user_id)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(jwtKey(secret));
  return { token, expires_at: expiresAt };
}

export async function verifyAccessToken(token: string, secret?: string): Promise<AccessClaims> {
  try {
    const { payload } = await jwtVerify(token, jwtKey(secret), { issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"] });
    if (typeof payload.sub !== "string" || typeof payload.sid !== "string") throw new Error("missing claims");
    return { user_id: payload.sub, session_id: payload.sid };
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 503) throw error;
    throw unauthorized("Access token is invalid or expired; refresh the session");
  }
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** PKCE (RFC 7636) S256 challenge for a verifier. */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}
