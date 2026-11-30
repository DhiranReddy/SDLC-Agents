import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { pickVerifiedEmail } from "../../src/auth/github.js";
import { safeRedirectPath } from "../../src/auth/google.js";
import { AttemptLimiter, hashPassword, passwordProblem, verifyPassword } from "../../src/auth/passwords.js";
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

test("passwords verify only against their own salted hash", async () => {
  const hash = await hashPassword("correct-horse-9");
  assert.match(hash, /^scrypt\$/);
  assert.notEqual(hash, await hashPassword("correct-horse-9"));
  assert.equal(await verifyPassword("correct-horse-9", hash), true);
  assert.equal(await verifyPassword("correct-horse-8", hash), false);
  assert.equal(await verifyPassword("correct-horse-9", null), false);
  assert.equal(await verifyPassword("correct-horse-9", "plaintext"), false);
});

test("weak passwords are rejected with a reason", () => {
  assert.match(passwordProblem("short1") ?? "", /at least 8/);
  assert.match(passwordProblem("onlyletters") ?? "", /Mix letters/);
  assert.match(passwordProblem("12345678") ?? "", /Mix letters/);
  assert.match(passwordProblem("annabelle-2024", "annabelle@example.com") ?? "", /email name/);
  assert.equal(passwordProblem("correct-horse-9", "ana@example.com"), null);
});

test("attempt limiter blocks after the limit until the window resets", () => {
  const limiter = new AttemptLimiter(2, 60_000);
  assert.equal(limiter.hit("k", 0), 0);
  assert.equal(limiter.hit("k", 1), 0);
  assert.equal(limiter.hit("k", 2), 60);
  assert.equal(limiter.hit("other", 2), 0);
  assert.equal(limiter.hit("k", 60_001), 0);
  limiter.hit("k", 60_002);
  limiter.reset("k");
  assert.equal(limiter.hit("k", 60_003), 0);
});

test("GitHub sign-in uses only a verified email, preferring the primary one", () => {
  assert.equal(pickVerifiedEmail([
    { email: "Old@Example.com", primary: false, verified: true },
    { email: "Main@Example.com", primary: true, verified: true },
  ]), "main@example.com");
  assert.equal(pickVerifiedEmail([
    { email: "main@example.com", primary: true, verified: false },
    { email: "alt@example.com", primary: false, verified: true },
  ]), "alt@example.com");
  assert.equal(pickVerifiedEmail([{ email: "main@example.com", primary: true, verified: false }]), null);
});
