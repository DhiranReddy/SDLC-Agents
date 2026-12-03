import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { test } from "node:test";
import Fastify from "fastify";
import { settings } from "../../src/config.js";
import { pool } from "../../src/db.js";
import { requestJson } from "../../src/http.js";
import { enqueueJob, processNextJob, registerJobHandler } from "../../src/jobs/queue.js";
import { traceContext } from "../../src/observability/context.js";
import { createLogger } from "../../src/observability/logger.js";
import { observability, requestIdOptions } from "../../src/observability/http.js";
import { currentTraceParent, startTracing, withSpan } from "../../src/observability/tracing.js";

test("configured OTLP exporter links HTTP, restored job context and failed child spans without exporting secrets", async () => {
  const batches: string[] = [];
  const collector = createServer(async (request, response) => {
    if (request.url === "/provider") {
      response.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
      return;
    }
    let body = "";
    for await (const chunk of request) body += String(chunk);
    batches.push(body);
    response.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  const address = collector.address();
  assert.ok(address && typeof address === "object");
  const previous = settings.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  settings.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = `http://127.0.0.1:${address.port}/v1/traces`;
  const log = createLogger(
    "api",
    new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    }),
  );
  const stop = await startTracing("api", log);
  const app = Fastify({ loggerInstance: log, ...requestIdOptions });
  app.register(observability);
  let queuedParent: string | null = null;
  let jobId: number | undefined;
  const secret = "sensitive-trace-token";
  const kind = `test_trace_${randomUUID().slice(0, 8)}`;
  registerJobHandler(kind, {
    run: async () => {
      assert.equal(traceContext.getStore()?.request_id, "traced-request");
      const result = await requestJson<{ ok: boolean }>("demo", "verify tracing", `http://127.0.0.1:${address.port}/provider`);
      assert.equal(result.ok, true);
      await assert.rejects(
        withSpan("model demo", { "model.provider": "demo" }, async () => {
          throw new Error(`Failed https://provider.example.test?access_token=${secret}`);
        }),
        /Failed/,
      );
    },
  });
  app.post("/queue", async () => {
    queuedParent = currentTraceParent();
    jobId = await enqueueJob(kind, {});
    return { queued: true };
  });
  let stopped = false;
  try {
    const response = await app.inject({
      method: "POST",
      url: "/queue",
      headers: { "x-request-id": "traced-request", traceparent: `00-${"1".repeat(32)}-${"2".repeat(16)}-01` },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(queuedParent);
    assert.equal((await pool.query<{ trace_parent: string }>("SELECT trace_parent FROM jobs WHERE id = $1", [jobId])).rows[0].trace_parent, queuedParent);
    assert.equal(await processNextJob(log, [kind]), jobId);
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM jobs WHERE id = $1", [jobId])).rows[0].status, "done");
    await stop();
    stopped = true;
    const body = batches.join("\n");
    assert.ok(!body.includes(secret));
    const spans = batches.flatMap((batch) => {
      const data = JSON.parse(batch) as {
        resourceSpans: Array<{
          scopeSpans: Array<{ spans: Array<{ name: string; traceId: string; spanId: string; parentSpanId: string; status?: { code: number } }> }>;
        }>;
      };
      return data.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans));
    });
    const http = spans.find((span) => span.name === "POST /queue");
    const job = spans.find((span) => span.name === `job ${kind}`);
    const model = spans.find((span) => span.name === "model demo");
    const provider = spans.find((span) => span.name === "provider demo");
    assert.ok(http && job && model && provider);
    assert.equal(http.traceId, "1".repeat(32));
    assert.equal(job.traceId, http.traceId);
    assert.equal(job.parentSpanId, http.spanId);
    assert.equal(model.parentSpanId, job.spanId);
    assert.equal(provider.parentSpanId, job.spanId);
    assert.equal(model.status?.code, 2);
  } finally {
    settings.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = previous;
    await app.close();
    if (!stopped) await stop();
    await new Promise<void>((resolve, reject) => collector.close((error) => (error ? reject(error) : resolve())));
    if (jobId !== undefined) await pool.query("DELETE FROM jobs WHERE id = $1", [jobId]);
    await pool.end();
  }
});
