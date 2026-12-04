import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { createSession } from "../../src/auth/sessions.js";
import { sha256, signAccessToken } from "../../src/auth/tokens.js";
import { settings } from "../../src/config.js";
import { pool } from "../../src/db.js";
import type { FetchLike } from "../../src/http.js";
import type { AuthenticatedUser } from "../../src/models.js";
import {
  cancelTelegramPairing, confirmTelegramPairing, finishSlackConnection, receiveTelegramUpdate,
  startNotificationConnection, telegramPairingStatus,
} from "../../src/notifications/connections.js";
import { createChannel, listChannels, updateChannel } from "../../src/notifications/service.js";
import { decryptSecret } from "../../src/secrets.js";
import { buildApp } from "../../src/main.js";

const original = {
  APP_PUBLIC_URL: settings.APP_PUBLIC_URL, SLACK_CLIENT_ID: settings.SLACK_CLIENT_ID,
  SLACK_CLIENT_SECRET: settings.SLACK_CLIENT_SECRET, TELEGRAM_BOT_TOKEN: settings.TELEGRAM_BOT_TOKEN,
  TELEGRAM_WEBHOOK_SECRET: settings.TELEGRAM_WEBHOOK_SECRET,
};
const tag = randomUUID();
const app = buildApp();
let fixture: SeedResult;
let user: AuthenticatedUser;
const options = { name: "Run updates", project_id: null, events: ["fix_ready" as const] };
const slackFetch: FetchLike = async (url, init) => {
  assert.equal(url, "https://slack.com/api/oauth.v2.access");
  assert.equal(new URLSearchParams(String(init?.body)).get("redirect_uri"), "https://agent.example.test/notification-connections/slack/callback");
  return Response.json({ ok: true, access_token: "do-not-store", team: { name: "Engineering" }, incoming_webhook: {
    channel: "#agent-updates", url: "https://hooks.slack.com/services/T/B/secret",
  } });
};
const telegramFetch: FetchLike = async (url, init) => {
  if (url.endsWith("/getMe")) return Response.json({ ok: true, result: { is_bot: true, username: "test_agent_bot" } });
  if (url.endsWith("/setWebhook")) {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.equal(body.url, "https://agent.example.test/notification-connections/telegram/webhook");
    assert.equal(body.secret_token, settings.TELEGRAM_WEBHOOK_SECRET);
  } else assert.ok(url.endsWith("/sendMessage"));
  return Response.json({ ok: true, result: true });
};

before(async () => {
  fixture = await seedE2E({ E2E_EMAIL: `notify-${tag}@example.test`, E2E_PROJECT: `Notify ${tag}` });
  const session = await createSession(fixture.user_id, {});
  user = { id: fixture.user_id, org_id: fixture.org_id, email: fixture.email, name: null, role: "super_admin", session_id: session.session_id };
  settings.APP_PUBLIC_URL = "https://agent.example.test";
  settings.SLACK_CLIENT_ID = "test-client";
  settings.SLACK_CLIENT_SECRET = "test-client-secret";
  settings.TELEGRAM_BOT_TOKEN = "12345:test-token";
  settings.TELEGRAM_WEBHOOK_SECRET = "test_webhook_secret";
});
after(async () => {
  Object.assign(settings, original);
  if (fixture) {
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  await app.close();
});

function state(url: string) { return new URL(url).searchParams.get("state")!; }
function update(url: string, chatId = 123456789, type = "private") {
  return { update_id: 1, message: { text: `/start ${new URL(url).searchParams.get("start")}`, chat: { id: chatId, type, username: "tester" } } };
}

test("Slack uses minimal scope, hashed single-use state, and stores only an encrypted webhook", async () => {
  const started = await startNotificationConnection(user, "slack", options);
  assert.equal(new URL(started.authorize_url).searchParams.get("scope"), "incoming-webhook");
  const saved = await pool.query("SELECT token_hash FROM notification_connection_requests WHERE id = $1", [started.id]);
  assert.equal(saved.rows[0].token_hash, sha256(state(started.authorize_url)));
  const channel = await finishSlackConnection(state(started.authorize_url), "code", false, slackFetch);
  assert.equal(channel.destination, "Engineering / #agent-updates");
  assert.equal(channel.connection_method, "slack_oauth");
  assert.ok(!JSON.stringify(channel).includes("secret"));
  const target = await pool.query("SELECT target_ciphertext FROM notification_channels WHERE id = $1", [channel.id]);
  assert.notEqual(target.rows[0].target_ciphertext, "https://hooks.slack.com/services/T/B/secret");
  assert.equal(decryptSecret(target.rows[0].target_ciphertext), "https://hooks.slack.com/services/T/B/secret");
  await assert.rejects(finishSlackConnection(state(started.authorize_url), "code", false, slackFetch), /already used/);
});

test("Slack rejects expired state, cancellation and HTTP-success provider failures", async () => {
  const expired = await startNotificationConnection(user, "slack", options);
  await pool.query("UPDATE notification_connection_requests SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.id]);
  await assert.rejects(finishSlackConnection(state(expired.authorize_url), "code", false, slackFetch), /expired/);
  const cancelled = await startNotificationConnection(user, "slack", options);
  await assert.rejects(finishSlackConnection(state(cancelled.authorize_url), undefined, true, slackFetch), /cancelled/);
  const rejected = await startNotificationConnection(user, "slack", options);
  await assert.rejects(finishSlackConnection(state(rejected.authorize_url), "code", false,
    async () => Response.json({ ok: false, error: "invalid_code" })), /did not authorize/);
});

test("Slack completion rechecks session revocation, active team and administrator membership", async () => {
  for (const change of ["revoke", "team", "role"] as const) {
    const session = await createSession(user.id, {});
    const initiatingUser = { ...user, session_id: session.session_id };
    const started = await startNotificationConnection(initiatingUser, "slack", options);
    if (change === "revoke") await pool.query("UPDATE auth_sessions SET revoked_at = now() WHERE id = $1", [session.session_id]);
    if (change === "team") await pool.query("UPDATE auth_sessions SET active_org_id = NULL WHERE id = $1", [session.session_id]);
    if (change === "role") await pool.query("UPDATE team_memberships SET role = 'developer' WHERE user_id = $1 AND org_id = $2", [user.id, user.org_id]);
    try { await assert.rejects(finishSlackConnection(state(started.authorize_url), "code", false, slackFetch), /permissions changed/); }
    finally { await pool.query("UPDATE team_memberships SET role = 'super_admin' WHERE user_id = $1 AND org_id = $2", [user.id, user.org_id]); }
  }
});

test("Slack rechecks permissions after exchanging the authorization code", async () => {
  const started = await startNotificationConnection(user, "slack", options);
  const count = (await listChannels(user.org_id)).length;
  try {
    await assert.rejects(finishSlackConnection(state(started.authorize_url), "code", false, async (url, init) => {
      await pool.query("UPDATE team_memberships SET role = 'developer' WHERE user_id = $1 AND org_id = $2", [user.id, user.org_id]);
      return slackFetch(url, init);
    }), /permissions changed/);
    assert.equal((await listChannels(user.org_id)).length, count);
  } finally {
    await pool.query("UPDATE team_memberships SET role = 'super_admin' WHERE user_id = $1 AND org_id = $2", [user.id, user.org_id]);
  }
});

test("Telegram ignores untrusted/group/replayed starts and requires the initiating browser's confirmation", async () => {
  const started = await startNotificationConnection(user, "telegram", options, telegramFetch);
  assert.equal(new URL(started.authorize_url).hostname, "t.me");
  const before = (await listChannels(user.org_id)).length;
  await assert.rejects(receiveTelegramUpdate("wrong", update(started.authorize_url), telegramFetch), /Invalid Telegram/);
  await assert.rejects(receiveTelegramUpdate("é".repeat(19), update(started.authorize_url), telegramFetch), /Invalid Telegram/);
  await receiveTelegramUpdate(settings.TELEGRAM_WEBHOOK_SECRET, update(started.authorize_url, 123, "group"), telegramFetch);
  assert.equal((await telegramPairingStatus(user, started.id)).state, "waiting");
  await assert.rejects(confirmTelegramPairing(user, started.id), /not ready/);
  await receiveTelegramUpdate(settings.TELEGRAM_WEBHOOK_SECRET, update(started.authorize_url), telegramFetch);
  await receiveTelegramUpdate(settings.TELEGRAM_WEBHOOK_SECRET, update(started.authorize_url, 999), telegramFetch);
  assert.equal((await telegramPairingStatus(user, started.id)).destination, "@tester");
  assert.equal((await listChannels(user.org_id)).length, before);
  const otherSession = await createSession(user.id, {});
  await assert.rejects(telegramPairingStatus({ ...user, session_id: otherSession.session_id }, started.id), /not found/);
  await assert.rejects(confirmTelegramPairing({ ...user, org_id: randomUUID() }, started.id), /not found/);
  const results = await Promise.allSettled([confirmTelegramPairing(user, started.id), confirmTelegramPairing(user, started.id)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const channels = await listChannels(user.org_id);
  assert.equal(channels.length, before + 1);
  const channel = channels.find((item) => item.kind === "telegram")!;
  const target = await pool.query("SELECT target_ciphertext FROM notification_channels WHERE id = $1", [channel.id]);
  assert.equal(decryptSecret(target.rows[0].target_ciphertext), "123456789");
  await assert.rejects(createChannel(user, { ...options, kind: "telegram", target: "123456789" }), /confirm the paired/);
});

test("cancelled and expired Telegram links cannot create destinations", async () => {
  const cancelled = await startNotificationConnection(user, "telegram", options, telegramFetch);
  await assert.rejects(cancelTelegramPairing({ ...user, org_id: randomUUID() }, cancelled.id), /not found/);
  await cancelTelegramPairing(user, cancelled.id);
  await receiveTelegramUpdate(settings.TELEGRAM_WEBHOOK_SECRET, update(cancelled.authorize_url), telegramFetch);
  await assert.rejects(telegramPairingStatus(user, cancelled.id), /not found/);
  const expired = await startNotificationConnection(user, "telegram", options, telegramFetch);
  await pool.query("UPDATE notification_connection_requests SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.id]);
  await receiveTelegramUpdate(settings.TELEGRAM_WEBHOOK_SECRET, update(expired.authorize_url), telegramFetch);
  await assert.rejects(confirmTelegramPairing(user, expired.id), /not ready/);
});

test("destination preferences are team-scoped and retain encrypted targets", async () => {
  const channel = await createChannel(user, { ...options, kind: "teams", target: "https://default.environment.api.powerplatform.com/workflows/test?sig=secret" });
  await assert.rejects(updateChannel({ ...user, org_id: randomUUID() }, channel.id, { ...options, is_enabled: false }), /not found/);
  const changed = await updateChannel(user, channel.id, { ...options, name: "Paused updates", project_id: fixture.project_id, is_enabled: false });
  assert.equal(changed.is_enabled, false);
  assert.equal(changed.project_id, fixture.project_id);
  assert.deepEqual(changed.events, ["fix_ready"]);
  assert.equal(changed.name, "Paused updates");
  assert.ok(!JSON.stringify(changed).includes("sig="));
});

test("REST connection routes enforce authentication, admin roles, pairing secrets and test-health persistence", async () => {
  const token = await signAccessToken({ user_id: user.id, session_id: user.session_id });
  const headers = { authorization: `Bearer ${token.token}` };
  assert.equal((await app.inject({ method: "GET", url: "/notification-connections/status" })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: "/notification-connections/status", headers })).statusCode, 200);
  const started = await app.inject({ method: "POST", url: "/notification-connections/slack/start", headers, payload: options });
  assert.equal(started.statusCode, 200, started.body);
  assert.ok(started.json().authorize_url.startsWith("https://slack.com/oauth/v2/authorize?"));
  const invalidTelegram = await app.inject({
    method: "POST", url: "/notification-channels", headers, payload: { ...options, kind: "telegram", target: "123456789" },
  });
  assert.equal(invalidTelegram.statusCode, 400, invalidTelegram.body);
  assert.equal((await app.inject({
    method: "POST", url: "/notification-connections/telegram/webhook",
    headers: { "x-telegram-bot-api-secret-token": "wrong" }, payload: { update_id: 1 },
  })).statusCode, 403);
  assert.equal((await app.inject({
    method: "POST", url: "/notification-connections/telegram/webhook",
    headers: { "x-telegram-bot-api-secret-token": settings.TELEGRAM_WEBHOOK_SECRET! }, payload: { update_id: 1 },
  })).statusCode, 200);
  const channel = await createChannel(user, { ...options, kind: "slack", target: "https://hooks.slack.com/services/T/B/secret" });
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response("ok");
    const sent = await app.inject({ method: "POST", url: `/notification-channels/${channel.id}/test`, headers });
    assert.equal(sent.statusCode, 200, sent.body);
    const tested = (await listChannels(user.org_id)).find((item) => item.id === channel.id)!;
    assert.ok(tested.last_tested_at);
    assert.equal(tested.last_error, null);
    globalThis.fetch = async () => new Response("denied", { status: 403 });
    assert.equal((await app.inject({ method: "POST", url: `/notification-channels/${channel.id}/test`, headers })).statusCode, 403);
    assert.match((await listChannels(user.org_id)).find((item) => item.id === channel.id)!.last_error!, /Test delivery failed/);
  } finally { globalThis.fetch = originalFetch; }
  try {
    await pool.query("UPDATE team_memberships SET role = 'developer' WHERE user_id = $1 AND org_id = $2", [user.id, user.org_id]);
    assert.equal((await app.inject({ method: "POST", url: "/notification-connections/slack/start", headers, payload: options })).statusCode, 403);
    assert.equal((await app.inject({
      method: "PATCH", url: `/notification-channels/${channel.id}`, headers, payload: { ...options, is_enabled: false },
    })).statusCode, 403);
    const listed = await app.inject({ method: "GET", url: "/notification-channels", headers });
    assert.equal(listed.statusCode, 200, listed.body);
    assert.ok(!listed.body.includes("target_ciphertext"));
    assert.ok(!listed.body.includes("/services/T/B/secret"));
  } finally {
    await pool.query("UPDATE team_memberships SET role = 'super_admin' WHERE user_id = $1 AND org_id = $2", [user.id, user.org_id]);
  }
});
