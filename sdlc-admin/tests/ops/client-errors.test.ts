import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Writable } from "node:stream";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { createSession } from "../../src/auth/sessions.js";
import { pool } from "../../src/db.js";
import { buildApp } from "../../src/main.js";
import { createLogger } from "../../src/observability/logger.js";

const lines: Array<Record<string, unknown>> = [];
const stream = new Writable({
  write(chunk, _encoding, done) {
    lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
    done();
  },
});
const app = buildApp({ logger: createLogger("api", stream) });
let fixture: SeedResult;
let token: string;

before(async () => {
  const tag = randomUUID();
  fixture = await seedE2E({ E2E_EMAIL: `logging-${tag}@example.test`, E2E_PROJECT: `Logging ${tag}` });
  token = (await createSession(fixture.user_id, {})).access_token;
});

after(async () => {
  if (fixture) {
    await pool.query("DELETE FROM rate_limits WHERE key = $1", [`client-errors:${fixture.user_id}`]);
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  await app.close();
});

const report = () => ({
  error_id: randomUUID(),
  event: "browser.boundary",
  message: "Failed to render page",
  path: "/onboarding",
  request_id: "original-request",
  error_code: "BROWSER_ERROR",
});

test("browser reporting requires authentication and exposes a safe support reference through CORS", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/client-errors",
    headers: { "x-request-id": "missing-login", origin: "http://localhost:3000" },
    payload: report(),
  });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().request_id, "missing-login");
  assert.equal(response.json().code, "AUTH_REQUIRED");
  assert.match(String(response.headers["access-control-expose-headers"]), /x-request-id/i);
  const preflight = await app.inject({
    method: "OPTIONS",
    url: "/client-errors",
    headers: {
      origin: "http://localhost:3000",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,x-request-id,content-type",
    },
  });
  assert.equal(preflight.statusCode, 204);
  assert.match(String(preflight.headers["access-control-allow-headers"]), /x-request-id/i);
});

test("browser errors are bounded, sanitized, tied to the authenticated team and rate limited", async () => {
  const headers = { authorization: `Bearer ${token}`, "x-request-id": "browser-report-request" };
  const secret = "sensitive-value-must-not-appear";
  const payload = {
    ...report(),
    message: `Failure https://example.test/callback?code=${secret}&state=${secret}`,
    stack: `Error: access_token=${secret}`,
    path: `/onboarding?code=${secret}`,
  };
  const response = await app.inject({ method: "POST", url: "/client-errors", headers, payload });
  assert.equal(response.statusCode, 202);
  assert.equal(response.json().error_id, payload.error_id);
  const entry = lines.find((line) => line.errorId === payload.error_id);
  assert.equal(entry?.teamId, fixture.org_id);
  assert.equal(entry?.userId, fixture.user_id);
  assert.equal(entry?.requestId, "browser-report-request");
  assert.equal(entry?.relatedRequestId, "original-request");
  assert.equal(entry?.path, "/onboarding");
  assert.ok(!JSON.stringify(lines).includes(secret));
  assert.ok(!JSON.stringify(lines).includes(token));
  const forged = await app.inject({ method: "POST", url: "/client-errors", headers, payload: { ...report(), team_id: "another-team" } });
  assert.equal(forged.statusCode, 422);
  const oversized = await app.inject({ method: "POST", url: "/client-errors", headers, payload: { ...report(), message: "x".repeat(2001) } });
  assert.equal(oversized.statusCode, 422);
  const tooLarge = await app.inject({ method: "POST", url: "/client-errors", headers, payload: { ...report(), stack: "x".repeat(25 * 1024) } });
  assert.equal(tooLarge.statusCode, 413);
  assert.equal(tooLarge.json().code, "PAYLOAD_TOO_LARGE");
  const malformed = await app.inject({
    method: "POST",
    url: "/client-errors",
    headers: { ...headers, "content-type": "application/json" },
    payload: `not-json-${secret}`,
  });
  assert.equal(malformed.statusCode, 400);
  assert.equal(malformed.json().code, "INVALID_JSON");
  assert.ok(!JSON.stringify(lines).includes(secret));
  assert.ok(!malformed.body.includes(secret));
  await pool.query("UPDATE rate_limits SET count = 30 WHERE key = $1", [`client-errors:${fixture.user_id}`]);
  const limited = await app.inject({ method: "POST", url: "/client-errors", headers, payload: report() });
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers["retry-after"]) > 0);
});
