import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test } from "node:test";
import Fastify from "fastify";
import { createLogger } from "../../src/observability/logger.js";
import { traceContext } from "../../src/observability/context.js";
import { observability, requestIdOptions } from "../../src/observability/http.js";
import { failureDetails } from "../../src/observability/failures.js";
import { AppError } from "../../src/errors.js";
import { settings } from "../../src/config.js";

function capture() {
  const lines: Array<Record<string, unknown>> = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
      done();
    },
  });
  const log = createLogger("api", stream);
  log.level = "info";
  return { lines, log };
}

test("JSON severity uses names at every level without changing severity filtering", () => {
  const { lines, log } = capture();
  log.level = "trace";
  const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
  for (const level of levels) log[level]("Severity check");
  assert.deepEqual(
    lines.map((line) => line.level),
    [...levels],
  );
  log.level = "warn";
  log.info("This must not be emitted");
  log.warn("This must be emitted");
  assert.equal(lines.length, 7);
  assert.equal(lines[6].level, "warn");
  assert.ok(lines.every((line) => line.component === "api" && typeof line.event === "string"));
});

test("release uses explicit deployment metadata before falling back to the application version", () => {
  const previous = { release: settings.APP_RELEASE, sha: settings.GIT_SHA };
  try {
    settings.APP_RELEASE = "1.4.2+deployment";
    settings.GIT_SHA = "a1b2c3d";
    let captured = capture();
    captured.log.info("Release check");
    assert.equal(captured.lines[0].release, "1.4.2+deployment");
    settings.APP_RELEASE = undefined;
    captured = capture();
    captured.log.info("Release check");
    assert.equal(captured.lines[0].release, "a1b2c3d");
    settings.GIT_SHA = undefined;
    captured = capture();
    captured.log.info("Release check");
    assert.match(String(captured.lines[0].release), /^\d+\.\d+\.\d+/);
  } finally {
    settings.APP_RELEASE = previous.release;
    settings.GIT_SHA = previous.sha;
  }
});

test("all logging entry forms mask OAuth queries, authorization, nested secrets, private payloads and error causes", () => {
  const { lines, log } = capture();
  const secret = "sensitive-value-must-not-appear";
  log.info(`OAuth returned https://auth.example.test/callback?code=${secret}&state=${secret}`);
  log.info(
    {
      req: { method: "GET", url: `/connections/atlassian/callback?code=${secret}&state=${secret}`, headers: { authorization: `Bearer ${secret}` } },
      nested: { password: secret, refresh_token: secret, input_tokens: 123 },
      payload: { harmless: secret },
      err: new Error(`access_token=${secret}`, { cause: new Error(`Authorization: Basic ${secret}`) }),
    },
    `password="${secret}"`,
  );
  log.child({ authorization: secret, user_id: "user-1" }).warn({ err: new Error(`https://user:${secret}@example.test/path?sig=${secret}`) }, "Child failure");
  log.error(new Error(`https://example.test?token=${secret}`));
  log.info(
    {
      nested: { password: 12345, code_verifier: secret, oauth_state: secret },
      purged: { oauth_states: 4, email_tokens: 2 },
      database: `postgresql://test:${secret}@localhost/test`,
    },
    `token=${secret}`,
  );
  const output = JSON.stringify(lines);
  assert.ok(!output.includes(secret), "a sensitive value leaked to the logger output");
  assert.ok(output.includes("[REDACTED]"));
  assert.ok(output.includes("input_tokens"));
  assert.equal(lines[0].service, "api");
  assert.equal(lines[0].level, "info");
  assert.equal(lines[2].level, "warn");
  assert.equal(lines[3].level, "error");
  assert.deepEqual(lines[4].nested, { password: "[REDACTED]", code_verifier: "[REDACTED]", oauth_state: "[REDACTED]" });
  assert.deepEqual(lines[4].purged, { oauth_states: 4, email_tokens: 2 });
  assert.equal(lines[2].userId, "user-1");
  assert.ok(typeof lines[0].time === "string");
});

test("HTTP summaries carry correlation and context without logging bodies or OAuth callback queries", async () => {
  const { lines, log } = capture();
  const app = Fastify({ loggerInstance: log, ...requestIdOptions });
  app.register(observability);
  app.post("/callback", async () => {
    const scope = traceContext.getStore();
    assert.equal(scope?.request_id, "support-123");
    if (scope) Object.assign(scope, { team_id: "team-1", user_id: "user-1" });
    return { ok: true };
  });
  app.options("/quiet", async (_request, reply) => reply.code(204).send());
  app.options("/bad", async (_request, reply) => reply.code(500).send());
  try {
    const response = await app.inject({
      method: "POST",
      url: "/callback?code=private-auth-code",
      headers: { "x-request-id": "support-123" },
      payload: { password: "private-body" },
    });
    assert.equal(response.headers["x-request-id"], "support-123");
    await app.inject({ method: "OPTIONS", url: "/quiet" });
    await app.inject({ method: "OPTIONS", url: "/bad" });
    const summary = lines.find((line) => line.requestId === "support-123" && line.event === "http.completed");
    assert.equal(summary?.teamId, "team-1");
    assert.equal(summary?.userId, "user-1");
    assert.equal(summary?.path, "/callback");
    assert.equal(summary?.method, "POST");
    assert.equal(summary?.statusCode, 200);
    assert.equal(typeof summary?.durationMs, "number");
    assert.ok(!JSON.stringify(lines).includes("private-auth-code"));
    assert.ok(!JSON.stringify(lines).includes("private-body"));
    assert.ok(!lines.some((line) => line.path === "/quiet"));
    assert.ok(lines.some((line) => line.path === "/bad" && line.level === "error"));
  } finally {
    await app.close();
  }
});

test("run failures have actionable stable codes without changing HTTP status behavior", () => {
  assert.deepEqual(failureDetails(new Error("git clone failed: remote: Invalid username or token")), {
    error_code: "SCM_AUTH_FAILED",
    retryable: false,
    action: "Reconnect the source-control account and verify repository permissions.",
  });
  const failure = new AppError(502, "Provider is unreachable", { code: "UPSTREAM_UNREACHABLE", retryable: true });
  assert.equal(failureDetails(failure).error_code, "UPSTREAM_UNREACHABLE");
  assert.equal(failureDetails(failure).retryable, true);
  assert.equal(failure.statusCode, 502);
});
