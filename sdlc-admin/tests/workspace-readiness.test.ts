import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../scripts/e2e-seed.js";
import { createSession } from "../src/auth/sessions.js";
import { signAccessToken } from "../src/auth/tokens.js";
import { settings } from "../src/config.js";
import { pool } from "../src/db.js";
import { buildApp } from "../src/main.js";
import { workspaceReadiness } from "../src/routes/health.js";

const original = { AGENT_FIX_MODEL: settings.AGENT_FIX_MODEL, ANTHROPIC_API_KEY: settings.ANTHROPIC_API_KEY, SANDBOX_DRIVER: settings.SANDBOX_DRIVER };
const originalProvider = process.env.AGENT_PROVIDER;
const app = buildApp();
let fixture: SeedResult;
let headers: { authorization: string };
before(async () => {
  fixture = await seedE2E({ E2E_EMAIL: `readiness-${randomUUID()}@example.test`, E2E_PROJECT: "Readiness test" });
  const session = await createSession(fixture.user_id, {});
  const token = await signAccessToken({ user_id: fixture.user_id, session_id: session.session_id });
  headers = { authorization: `Bearer ${token.token}` };
  settings.AGENT_FIX_MODEL = "readiness-test-model";
  settings.ANTHROPIC_API_KEY = undefined;
  settings.SANDBOX_DRIVER = "fly";
  delete process.env.AGENT_PROVIDER;
});
after(async () => {
  Object.assign(settings, original);
  if (originalProvider === undefined) delete process.env.AGENT_PROVIDER;
  else process.env.AGENT_PROVIDER = originalProvider;
  if (fixture) {
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  await app.close();
});

test("readiness is administrator-only and unavailable infrastructure is not reported as ready", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/workspace/readiness" })).statusCode, 401);
  const response = await app.inject({ method: "GET", url: "/workspace/readiness", headers });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().sandbox.state, "unavailable");
  assert.equal(response.json().model.state, "missing");
  await pool.query("UPDATE team_memberships SET role = 'contributor' WHERE user_id = $1 AND org_id = $2", [fixture.user_id, fixture.org_id]);
  try { assert.equal((await app.inject({ method: "GET", url: "/workspace/readiness", headers })).statusCode, 403); }
  finally { await pool.query("UPDATE team_memberships SET role = 'super_admin' WHERE user_id = $1 AND org_id = $2", [fixture.user_id, fixture.org_id]); }
});

test("configured credentials and a responding daemon remain explicitly unverified without exposing secrets or internal errors", async () => {
  settings.ANTHROPIC_API_KEY = "readiness-test-secret";
  const reachable = await workspaceReadiness(fixture.user_id, async () => null);
  assert.equal(reachable.model.state, "configured");
  assert.match(reachable.model.detail, /not verified/);
  assert.equal(reachable.sandbox.state, "reachable");
  assert.match(reachable.sandbox.detail, /still need a real run/);
  const unavailable = await workspaceReadiness(fixture.user_id, async () => "internal path /private/daemon.sock");
  assert.equal(unavailable.sandbox.state, "unavailable");
  assert.ok(!JSON.stringify([reachable, unavailable]).includes("readiness-test-secret"));
  assert.ok(!JSON.stringify(unavailable).includes("/private/daemon.sock"));
});

test("the offline fake provider is never presented as configured live model access", async () => {
  settings.AGENT_FIX_MODEL = "fake:readiness";
  const result = await workspaceReadiness(fixture.user_id, async () => null);
  assert.equal(result.model.state, "missing");
  assert.match(result.model.detail, /offline fake provider/);
});

test("legacy Hugging Face fix models are reported as unsupported", async () => {
  const previous = settings.AGENT_FIX_MODEL;
  settings.AGENT_FIX_MODEL = "hf:org/old-model";
  try {
    const result = await workspaceReadiness(fixture.user_id, async () => null);
    assert.equal(result.model.state, "missing");
    assert.match(result.model.detail, /Hugging Face support was removed/);
  } finally {
    settings.AGENT_FIX_MODEL = previous;
  }
});
