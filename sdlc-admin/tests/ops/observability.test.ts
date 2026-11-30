import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test } from "node:test";
import Fastify from "fastify";
import { settings } from "../../src/config.js";
import { buildApp } from "../../src/main.js";
import { currentRequestId, requestIdFrom } from "../../src/observability/context.js";
import { observability, requestIdOptions } from "../../src/observability/http.js";
import { Counter, Histogram, Registry } from "../../src/observability/metrics.js";
import { operatorAccess } from "../../src/observability/routes.js";

const SAMPLE = /^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\.)*"(,[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\.)*")*\})? (-?\d+(\.\d+)?(e[+-]?\d+)?|NaN|[+-]Inf)$/;

function assertExpositionFormat(text: string): void {
  assert.ok(text.endsWith("\n"));
  for (const line of text.trimEnd().split("\n")) {
    if (line.startsWith("# HELP ") || line.startsWith("# TYPE ")) continue;
    assert.match(line, SAMPLE, `not a valid sample line: ${line}`);
  }
}

test("request ids: a sane incoming X-Request-Id is echoed, anything else is replaced", () => {
  assert.equal(requestIdFrom("abc-123.def_4:5"), "abc-123.def_4:5");
  for (const bad of ["", "has space", "x".repeat(200), "<script>", "line\nbreak"]) {
    assert.match(requestIdFrom(bad), /^[0-9a-f-]{36}$/);
  }
});

test("every request log line carries the request id, and handlers see it after the body is parsed", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
      done();
    },
  });
  const app = Fastify({ logger: { level: "info", stream }, ...requestIdOptions });
  app.register(observability);
  app.post("/echo", async (request) => {
    request.log.info("handling");
    return { id: currentRequestId() };
  });
  try {
    const response = await app.inject({ method: "POST", url: "/echo", headers: { "x-request-id": "trace-42" }, payload: { big: "x".repeat(10_000) } });
    assert.equal(response.headers["x-request-id"], "trace-42");
    assert.deepEqual(response.json(), { id: "trace-42" });
    const requestLines = lines.filter((line) => line.msg === "handling" || line.msg === "incoming request" || line.msg === "request completed");
    assert.equal(requestLines.length, 3);
    for (const line of requestLines) assert.equal(line.request_id, "trace-42");

    const generated = await app.inject({ method: "POST", url: "/echo", headers: { "x-request-id": "not ok!" }, payload: {} });
    assert.match(String(generated.headers["x-request-id"]), /^[0-9a-f-]{36}$/);
    assert.equal((generated.json() as { id: string }).id, generated.headers["x-request-id"]);
  } finally {
    await app.close();
  }
});

test("the registry renders Prometheus text format with escaped labels and cumulative buckets", async () => {
  const registry = new Registry();
  const counter = registry.register(new Counter("demo_total", "A demo\ncounter", ["path"]));
  const histogram = registry.register(new Histogram("demo_seconds", "Latency", ["op"], [0.1, 1]));
  counter.inc({ path: "a\"b\\c\nd" }, 2);
  histogram.observe({ op: "x" }, 0.05);
  histogram.observe({ op: "x" }, 0.5);
  histogram.observe({ op: "x" }, 5);
  const text = await registry.render();
  assertExpositionFormat(text);
  assert.ok(text.includes("# HELP demo_total A demo\\ncounter\n# TYPE demo_total counter\n"));
  assert.ok(text.includes("demo_total{path=\"a\\\"b\\\\c\\nd\"} 2\n"));
  assert.ok(text.includes("demo_seconds_bucket{op=\"x\",le=\"0.1\"} 1\n"));
  assert.ok(text.includes("demo_seconds_bucket{op=\"x\",le=\"1\"} 2\n"));
  assert.ok(text.includes("demo_seconds_bucket{op=\"x\",le=\"+Inf\"} 3\n"));
  assert.ok(text.includes("demo_seconds_count{op=\"x\"} 3\n"));
});

test("operator access: token required when configured; without one, hidden in production", () => {
  assert.equal(operatorAccess(undefined, { METRICS_TOKEN: undefined, ENVIRONMENT: "development" }), "ok");
  assert.equal(operatorAccess(undefined, { METRICS_TOKEN: undefined, ENVIRONMENT: "production" }), "disabled");
  assert.equal(operatorAccess(undefined, { METRICS_TOKEN: "t0ken", ENVIRONMENT: "production" }), "unauthorized");
  assert.equal(operatorAccess("Bearer nope!", { METRICS_TOKEN: "t0ken", ENVIRONMENT: "production" }), "unauthorized");
  assert.equal(operatorAccess("Bearer t0ken", { METRICS_TOKEN: "t0ken", ENVIRONMENT: "production" }), "ok");
});

test("GET /metrics exposes HTTP, queue and process metrics behind the metrics token", async () => {
  const app = buildApp();
  const previous = settings.METRICS_TOKEN;
  try {
    const health = await app.inject({ method: "GET", url: "/health", headers: { "x-request-id": "health-check-1" } });
    assert.equal(health.headers["x-request-id"], "health-check-1");

    settings.METRICS_TOKEN = undefined;
    const open = await app.inject({ method: "GET", url: "/metrics" });
    assert.equal(open.statusCode, 200);
    assert.match(String(open.headers["content-type"]), /^text\/plain; version=0\.0\.4/);
    assertExpositionFormat(open.body);
    assert.match(open.body, /^http_requests_total\{method="GET",route="\/health",status="(200|503)"\} \d+$/m);
    assert.match(open.body, /^http_request_duration_seconds_bucket\{method="GET",route="\/health",status="(200|503)",le="\+Inf"\} \d+$/m);
    for (const name of ["sdlc_job_queue_depth", "sdlc_fix_runs_started_total", "sdlc_model_tokens_total", "sdlc_chat_turns_total", "process_uptime_seconds"]) {
      assert.ok(open.body.includes(`# TYPE ${name} `), `missing ${name}`);
    }
    assert.match(open.body, /^sdlc_job_queue_depth\{status="dead"\} \d+$/m);

    settings.METRICS_TOKEN = "metrics-test-token";
    assert.equal((await app.inject({ method: "GET", url: "/metrics" })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/metrics", headers: { authorization: "Bearer wrong" } })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/ops/jobs" })).statusCode, 401);
    const authorised = await app.inject({ method: "GET", url: "/metrics", headers: { authorization: "Bearer metrics-test-token" } });
    assert.equal(authorised.statusCode, 200);
    const dead = await app.inject({ method: "GET", url: "/ops/jobs?status=dead&limit=5", headers: { authorization: "Bearer metrics-test-token" } });
    assert.equal(dead.statusCode, 200);
    assert.ok(Array.isArray((dead.json() as { jobs: unknown[] }).jobs));
  } finally {
    settings.METRICS_TOKEN = previous;
    await app.close();
  }
});
