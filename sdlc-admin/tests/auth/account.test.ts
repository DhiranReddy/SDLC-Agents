import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";

// Real local database (from config); mail never leaves the process.
process.env.MAIL_PROVIDER = "log";

const { pool } = await import("../../src/db.js");
const { createPasswordUser, upsertOAuthUser } = await import("../../src/auth/identities.js");
const { createSession } = await import("../../src/auth/sessions.js");
const { verifyPassword } = await import("../../src/auth/passwords.js");
const { sha256 } = await import("../../src/auth/tokens.js");
const { hitRateLimit, resetRateLimit } = await import("../../src/auth/rate-limit.js");
const account = await import("../../src/auth/account.js");
const { authRoutes } = await import("../../src/routes/auth.js");
const { default: Fastify } = await import("fastify");
const { default: cookie } = await import("@fastify/cookie");
const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");

function buildAuthApp() {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.register(cookie);
  app.register(authRoutes);
  return app;
}

const runId = randomBytes(4).toString("hex");
const createdEmails: string[] = [];
const sentLinks: string[] = [];
const log = {
  info: (details: { mail?: { link?: string } }) => { if (details.mail?.link) sentLinks.push(details.mail.link); },
  warn: () => undefined,
};
let reachable = true;

async function newUser(label: string, password = "Start#Pass-2026") {
  const email = `authtest-${runId}-${label}@example.test`;
  createdEmails.push(email);
  const user = await createPasswordUser({ name: `Test ${label}`, email, password });
  return { id: user.id, email };
}

const userRow = async (id: string) =>
  (await pool.query<{ email_verified: boolean; password_hash: string | null }>(
    "SELECT email_verified, password_hash FROM users WHERE id = $1", [id])).rows[0];

const activeSessions = async (id: string) =>
  (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL", [id])).rows[0].n;

before(async () => {
  try {
    await pool.query("SELECT 1 FROM email_tokens LIMIT 1");
  } catch {
    reachable = false;
  }
});

after(async () => {
  if (reachable && createdEmails.length) {
    await pool.query(
      "DELETE FROM orgs WHERE id IN (SELECT org_id FROM users WHERE email = ANY($1::text[]))",
      [createdEmails],
    );
    await pool.query("DELETE FROM rate_limits WHERE key LIKE $1", [`%${runId}%`]);
  }
  await pool.end();
});

test("email tokens are single use, expire and are bound to their purpose", async (t) => {
  if (!reachable) return t.skip("database not reachable");
  const user = await newUser("tokens");

  const token = await account.createEmailToken(user.id, "verify_email");
  const stored = await pool.query("SELECT 1 FROM email_tokens WHERE token_hash = $1", [sha256(token)]);
  assert.equal(stored.rowCount, 1, "only the hash is stored");
  await assert.rejects(account.consumeEmailToken(token, "reset_password"), /invalid or has expired/);
  assert.equal(await account.consumeEmailToken(token, "verify_email"), user.id);
  await assert.rejects(account.consumeEmailToken(token, "verify_email"), /invalid or has expired/);

  const expired = await account.createEmailToken(user.id, "reset_password");
  await pool.query("UPDATE email_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [sha256(expired)]);
  await assert.rejects(account.consumeEmailToken(expired, "reset_password"), /invalid or has expired/);

  const first = await account.createEmailToken(user.id, "reset_password");
  const second = await account.createEmailToken(user.id, "reset_password");
  await assert.rejects(account.consumeEmailToken(first, "reset_password"), /invalid/, "a newer link replaces older ones");
  assert.equal(await account.consumeEmailToken(second, "reset_password"), user.id);
  await assert.rejects(account.consumeEmailToken("not-a-real-token", "reset_password"), /invalid/);
});

test("verifying the email lets a Google sign-in with the same address link to the account", async (t) => {
  if (!reachable) return t.skip("database not reachable");
  const user = await newUser("verify");
  assert.equal((await userRow(user.id)).email_verified, false);

  await account.sendVerificationEmail(user.id, log);
  const link = new URL(sentLinks.at(-1)!);
  assert.equal(link.pathname, "/verify-email");
  await account.verifyEmail(link.searchParams.get("token")!);
  assert.equal((await userRow(user.id)).email_verified, true);
  await assert.rejects(account.verifyEmail(link.searchParams.get("token")!), /invalid/);
  await assert.rejects(account.sendVerificationEmail(user.id, log), /already verified/);

  const linked = await upsertOAuthUser({
    kind: "google", subject: `test-${runId}`, email: user.email, name: null, picture: null, hosted_domain: null,
  });
  assert.deepEqual(linked, { id: user.id, is_new: false });
});

test("password reset checks strength, proves the email and revokes every session", async (t) => {
  if (!reachable) return t.skip("database not reachable");
  const user = await newUser("reset");
  await createSession(user.id, {});
  await createSession(user.id, {});
  assert.equal(await account.requestPasswordReset(user.email.toUpperCase(), log), true);
  const token = new URL(sentLinks.at(-1)!).searchParams.get("token")!;

  await assert.rejects(account.resetPassword(token, "weak"), /at least 8/);
  assert.equal(await activeSessions(user.id), 2, "a rejected password leaves sessions and the link intact");

  const result = await account.resetPassword(token, "New#Secret-77");
  assert.equal(result.revoked_sessions, 2);
  assert.equal(await activeSessions(user.id), 0);
  const row = await userRow(user.id);
  assert.equal(row.email_verified, true);
  assert.equal(await verifyPassword("New#Secret-77", row.password_hash), true);
  await assert.rejects(account.resetPassword(token, "Other#Secret-88"), /invalid/);
});

test("forgot password answers the same whether or not the account exists", async (t) => {
  if (!reachable) return t.skip("database not reachable");
  const user = await newUser("forgot");
  assert.equal(await account.requestPasswordReset(`nobody-${runId}@example.test`, log), false);

  const app = buildAuthApp();
  try {
    const known = await app.inject({ method: "POST", url: "/auth/password/forgot", payload: { email: user.email } });
    const unknown = await app.inject({ method: "POST", url: "/auth/password/forgot", payload: { email: `nobody-${runId}@example.test` } });
    assert.equal(known.statusCode, 204);
    assert.equal(unknown.statusCode, 204);
    assert.equal(known.body, unknown.body);
    // Let the background lookup finish before cleanup.
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    await app.close();
    await resetRateLimit("forgot:ip:127.0.0.1");
    await resetRateLimit(`forgot:email:${user.email}`);
    await resetRateLimit(`forgot:email:nobody-${runId}@example.test`);
  }
});

test("password change requires the current password when one exists and keeps only this session", async (t) => {
  if (!reachable) return t.skip("database not reachable");
  const user = await newUser("change");
  const current = await createSession(user.id, {});
  await createSession(user.id, {});
  const self = { id: user.id, session_id: current.session_id };

  await assert.rejects(account.changePassword(self, undefined, "Next#Pass-2026"), /current password/);
  await assert.rejects(account.changePassword(self, "Wrong#Pass-1", "Next#Pass-2026"), /incorrect/);
  await assert.rejects(account.changePassword(self, "Start#Pass-2026", "Start#Pass-2026"), /different/);
  await assert.rejects(account.changePassword(self, "Start#Pass-2026", "letters"), /at least 8/);
  assert.deepEqual(await account.changePassword(self, "Start#Pass-2026", "Next#Pass-2026"), { had_password: true });
  assert.equal(await verifyPassword("Next#Pass-2026", (await userRow(user.id)).password_hash), true);
  assert.equal(await activeSessions(user.id), 1);

  // An OAuth-only account can set a first password without a current one.
  const oauthEmail = `authtest-${runId}-oauth@example.test`;
  createdEmails.push(oauthEmail);
  const oauth = await upsertOAuthUser({ kind: "github", subject: `gh-${runId}`, email: oauthEmail, name: null, picture: null, hosted_domain: null });
  const session = await createSession(oauth.id, {});
  assert.deepEqual(await account.changePassword({ id: oauth.id, session_id: session.session_id }, undefined, "First#Pass-2026"), { had_password: false });
});

test("Postgres rate limiter blocks after the limit until the window resets", async (t) => {
  if (!reachable) return t.skip("database not reachable");
  const key = `test:${runId}:limiter`;
  assert.equal(await hitRateLimit(key, 2, 60_000), 0);
  assert.equal(await hitRateLimit(key, 2, 60_000), 0);
  const wait = await hitRateLimit(key, 2, 60_000);
  assert.ok(wait > 0 && wait <= 60, `waits up to the window (${wait}s)`);
  assert.equal(await hitRateLimit(`test:${runId}:other`, 2, 60_000), 0);
  await resetRateLimit(key);
  assert.equal(await hitRateLimit(key, 2, 60_000), 0);

  const short = `test:${runId}:short`;
  await hitRateLimit(short, 1, 300);
  assert.ok(await hitRateLimit(short, 1, 300) > 0);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(await hitRateLimit(short, 1, 300), 0, "a new window starts after reset_at");

  const counts = await Promise.all(Array.from({ length: 10 }, () => hitRateLimit(`test:${runId}:race`, 5, 60_000)));
  assert.equal(counts.filter((wait) => wait > 0).length, 5, "concurrent hits are counted atomically");

  const longKey = `test:${runId}:${"x".repeat(300)}`;
  assert.equal(await hitRateLimit(longKey, 1, 60_000), 0, "keys longer than the column are hashed");
  assert.ok(await hitRateLimit(longKey, 1, 60_000) > 0);
  await resetRateLimit(longKey);
});
