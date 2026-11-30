import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { safeRedirectPath } from "../../src/auth/google.js";
import { pkceChallenge, signAccessToken, verifyAccessToken } from "../../src/auth/tokens.js";

const secret = randomBytes(48).toString("base64");

test("access tokens verify only with the right key and before they expire", async () => {
  const { token } = await signAccessToken({ user_id: "u1", session_id: "s1" }, 15, secret);
  assert.deepEqual(await verifyAccessToken(token, secret), { user_id: "u1", session_id: "s1" });
  await assert.rejects(verifyAccessToken(token, randomBytes(48).toString("base64")), /invalid or expired/);
  const expired = await signAccessToken({ user_id: "u1", session_id: "s1" }, -1, secret);
  await assert.rejects(verifyAccessToken(expired.token, secret), /invalid or expired/);
  await assert.rejects(verifyAccessToken(`${token.slice(0, -2)}xx`, secret), /invalid or expired/);
});

test("PKCE challenge is the base64url SHA-256 of the verifier", () => {
  assert.equal(pkceChallenge("verifier"), createHash("sha256").update("verifier").digest("base64url"));
});

test("sign-in redirects only go to paths on the frontend", () => {
  assert.equal(safeRedirectPath("/onboarding?step=2"), "/onboarding?step=2");
  for (const unsafe of ["https://evil.example.com", "//evil.example.com", "/\\evil", undefined]) {
    assert.equal(safeRedirectPath(unsafe), "/");
  }
});
