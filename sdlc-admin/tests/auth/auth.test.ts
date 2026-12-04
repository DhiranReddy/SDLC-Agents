import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { pickVerifiedEmail } from "../../src/auth/github.js";
import { safeRedirectPath } from "../../src/auth/google.js";
import { hashPassword, passwordProblem, verifyPassword } from "../../src/auth/passwords.js";
import { mailProvider, toMessage } from "../../src/mail/mailer.js";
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

test("transactional mail uses the configured provider, else the first fully configured sender, else the log", () => {
  const outlook = { OUTLOOK_TENANT_ID: "t", OUTLOOK_CLIENT_ID: "c", OUTLOOK_CLIENT_SECRET: "s", OUTLOOK_SENDER: "a@x.test" };
  const gmail = { GMAIL_CLIENT_ID: "c", GMAIL_CLIENT_SECRET: "s", GMAIL_REFRESH_TOKEN: "r", GMAIL_SENDER: "a@x.test" };
  assert.equal(mailProvider({}), "log");
  assert.equal(mailProvider({ ...gmail, OUTLOOK_TENANT_ID: "t" }), "gmail");
  assert.equal(mailProvider({ ...outlook, ...gmail }), "outlook");
  assert.equal(mailProvider({ ...outlook, MAIL_PROVIDER: "log" }), "log");
  const resend = { RESEND_API_KEY: "test-resend-key", RESEND_FROM_EMAIL: "SDLC Agent <mail@example.test>" };
  assert.equal(mailProvider(resend), "resend");
  assert.equal(mailProvider({ RESEND_API_KEY: resend.RESEND_API_KEY }), "log");
  assert.equal(mailProvider({ ...resend, MAIL_PROVIDER: "resend" }), "resend");
  const message = toMessage({ to: "a@x.test", subject: "Reset", lines: ["Hi"], action: { label: "Reset password", url: "https://app/reset" }, note: "1 hour" });
  assert.deepEqual(message.links, [{ title: "Reset password", url: "https://app/reset" }]);
  assert.deepEqual(message.lines, ["Hi", "", "1 hour"]);
});
