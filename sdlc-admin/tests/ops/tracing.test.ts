import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { test } from "node:test";
import Fastify from "fastify";
import { SpanStatusCode } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { SimpleSpanProcessor, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { instrumented, type ModelProvider } from "../../src/agent/providers/index.js";
import { McpToolbox } from "../../src/agent/toolbox.js";
import { loadSettings, settings } from "../../src/config.js";
import { pool } from "../../src/db.js";
import { requestJson } from "../../src/http.js";
import { enqueueJob, processNextJob, registerJobHandler } from "../../src/jobs/queue.js";
import { traceContext } from "../../src/observability/context.js";
import { createLogger } from "../../src/observability/logger.js";
import { observability, requestIdOptions } from "../../src/observability/http.js";
import { currentTraceParent, metadataOnlyExporter, startTracing, traceExportOptions, withSpan } from "../../src/observability/tracing.js";

test("LangSmith routing requires explicit opt-in, credentials and an agent without overriding generic OTLP", () => {
  const env = {
    LANGSMITH_TRACING: "true", LANGSMITH_API_KEY: "test-langsmith-key", LANGSMITH_AGENT_ID: "sdlc-agent",
    LANGSMITH_AGENT_ENVIRONMENT: "development", LANGSMITH_WORKSPACE_ID: "00000000-0000-4000-8000-000000000001",
  };
  assert.equal(traceExportOptions(loadSettings({ LANGSMITH_API_KEY: env.LANGSMITH_API_KEY })), null);
  assert.deepEqual(traceExportOptions(loadSettings(env)), {
    destination: "langsmith", url: "https://apac.api.smith.langchain.com/otel/v1/traces",
    headers: {
      "x-api-key": env.LANGSMITH_API_KEY, "Langsmith-Agent-Id": "sdlc-agent",
      "Langsmith-Agent-Environment": "development", "x-tenant-id": env.LANGSMITH_WORKSPACE_ID,
    },
  });
  assert.equal(traceExportOptions(loadSettings({ ...env, LANGSMITH_ENDPOINT: "https://eu.api.smith.langchain.com/" }))?.url,
    "https://eu.api.smith.langchain.com/otel/v1/traces");
  assert.throws(() => traceExportOptions(loadSettings({ ...env, LANGSMITH_API_KEY: undefined })), /requires LANGSMITH_API_KEY/);
  assert.throws(() => traceExportOptions(loadSettings({ ...env, LANGSMITH_AGENT_ID: undefined })), /requires LANGSMITH_AGENT_ID/);
  assert.throws(() => traceExportOptions(loadSettings({ ...env, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://collector.example.test/v1/traces" })), /not both/);
  for (const endpoint of ["http://collector.example.test", "https://key@example.test", "https://example.test/otel", "https://example.test?key=secret"]) {
    assert.throws(() => traceExportOptions(loadSettings({ ...env, LANGSMITH_ENDPOINT: endpoint })), /HTTPS API origin/);
  }
  assert.throws(() => traceExportOptions(loadSettings({ ...env, ENVIRONMENT: "production", LANGSMITH_ENDPOINT: "http://localhost:8888" })), /HTTPS API origin/);
  assert.deepEqual(traceExportOptions(loadSettings({
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://collector.example.test/v1/traces",
    OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer%20test",
  })), {
    destination: "otlp", url: "https://collector.example.test/v1/traces", headers: { authorization: "Bearer test" },
  });
});

test("LangSmith sends authenticated protobuf and only allowlisted metadata, not content, errors or resource secrets", async (t) => {
  const requests: Array<{ url: string | undefined; headers: import("node:http").IncomingHttpHeaders; body: Buffer }> = [];
  const collector = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    requests.push({ url: request.url, headers: request.headers, body: Buffer.concat(chunks) });
    response.writeHead(200, { "Content-Type": "application/x-protobuf" }).end();
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => collector.close((error) => error ? reject(error) : resolve())));
  const address = collector.address();
  assert.ok(address && typeof address === "object");
  const options = traceExportOptions(loadSettings({
    LANGSMITH_TRACING: "true", LANGSMITH_API_KEY: "test-auth-header-only", LANGSMITH_AGENT_ID: "sdlc-agent",
    LANGSMITH_ENDPOINT: `http://127.0.0.1:${address.port}`,
  }));
  assert.ok(options);
  const outgoing: ReadableSpan[] = [];
  const protobuf = new OTLPTraceExporter({ url: options.url, headers: options.headers });
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": "private-service", "secret.resource": "private-resource-content" }),
    spanProcessors: [new SimpleSpanProcessor({ exporter: metadataOnlyExporter({
      export: (spans, callback) => { outgoing.push(...spans); protobuf.export(spans, callback); },
      shutdown: () => protobuf.shutdown(),
    }, "worker") })],
  });
  try {
    const span = provider.getTracer("private-scope").startSpan("private-span-content", {
      attributes: {
        "langsmith.span.kind": "llm", "gen_ai.system": "anthropic", "gen_ai.request.model": "demo",
        "gen_ai.usage.input_tokens": 123, "gen_ai.usage.output_tokens": 45, "gen_ai.usage.total_tokens": 168,
        "gen_ai.prompt": "private-prompt-content", "gen_ai.completion": "private-source-content",
        "tool_arguments": "private-tool-content", "request.id": "private-user-id",
      },
      links: [{ context: { traceId: "1".repeat(32), spanId: "2".repeat(16), traceFlags: 1 }, attributes: { content: "private-link-content" } }],
    });
    span.addEvent("private-event-content", { content: "private-output-content" });
    span.recordException(new Error("private-error-content"));
    span.setStatus({ code: SpanStatusCode.ERROR, message: "private-status-content" });
    span.end();
    await provider.forceFlush();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "/otel/v1/traces");
    assert.equal(requests[0].headers["content-type"], "application/x-protobuf");
    assert.equal(requests[0].headers["x-api-key"], "test-auth-header-only");
    assert.equal(requests[0].headers["langsmith-agent-id"], "sdlc-agent");
    assert.equal(requests[0].headers["langsmith-agent-environment"], "local");
    assert.ok(requests[0].body.includes(Buffer.from("gen_ai.usage.input_tokens")));
    assert.doesNotMatch(requests[0].body.toString(), /private-|test-auth-header-only/);
    assert.equal(outgoing[0].name, "model");
    assert.equal(outgoing[0].attributes["gen_ai.usage.input_tokens"], 123);
    assert.equal(outgoing[0].attributes["gen_ai.usage.output_tokens"], 45);
    assert.deepEqual(outgoing[0].status, { code: SpanStatusCode.ERROR });
    assert.deepEqual(outgoing[0].resource.attributes, { "service.name": "sdlc-worker" });
    assert.deepEqual(outgoing[0].events, []);
    assert.deepEqual(outgoing[0].links, []);
    assert.equal(outgoing[0].spanContext().traceId.length, 32);
  } finally {
    await provider.shutdown();
  }
});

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
  const previousLangSmith = settings.LANGSMITH_TRACING;
  // A developer's config.yaml/.env may enable LangSmith, which refuses to start alongside generic OTLP.
  settings.LANGSMITH_TRACING = false;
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
      const model = instrumented<ModelProvider>({
        id: "anthropic",
        stream: async () => ({ content: [], stop_reason: "end_turn", usage: { input_tokens: 17, output_tokens: 4 } }),
      });
      await model.stream({ model: "demo", system: secret, messages: [], tools: [], maxTokens: 10 });
      await assert.rejects(withSpan("failed model", {}, async () => {
        throw new Error(`Failed https://provider.example.test?access_token=${secret}`);
      }), /Failed/);
      const server = new McpServer({ name: "trace-tools", version: "1.0.0" });
      server.registerTool("failing_tool", {}, async () => ({ content: [{ type: "text", text: secret }], isError: true }));
      const toolbox = await McpToolbox.connect([server]);
      try {
        const tool = await toolbox.call("failing_tool", { content: secret });
        assert.equal(tool.is_error, true);
      } finally {
        await toolbox.close();
      }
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
          scopeSpans: Array<{ spans: Array<{
            name: string; traceId: string; spanId: string; parentSpanId: string; status?: { code: number };
            attributes: Array<{ key: string; value: { stringValue?: string; intValue?: string } }>;
          }> }>;
        }>;
      };
      return data.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans));
    });
    const http = spans.find((span) => span.name === "POST /queue");
    const job = spans.find((span) => span.name === `job ${kind}`);
    const model = spans.find((span) => span.name === "model anthropic");
    const failed = spans.find((span) => span.name === "failed model");
    const tool = spans.find((span) => span.name === "tool");
    const provider = spans.find((span) => span.name === "provider demo");
    assert.ok(http && job && model && provider && failed && tool);
    assert.equal(http.traceId, "1".repeat(32));
    assert.equal(job.traceId, http.traceId);
    assert.equal(job.parentSpanId, http.spanId);
    assert.equal(model.parentSpanId, job.spanId);
    assert.equal(provider.parentSpanId, job.spanId);
    assert.equal(failed.status?.code, 2);
    assert.equal(tool.status?.code, 2);
    assert.equal(tool.parentSpanId, job.spanId);
    assert.equal(model.attributes.find((attribute) => attribute.key === "gen_ai.request.model")?.value.stringValue, "demo");
    assert.equal(Number(model.attributes.find((attribute) => attribute.key === "gen_ai.usage.input_tokens")?.value.intValue), 17);
    assert.equal(Number(model.attributes.find((attribute) => attribute.key === "gen_ai.usage.output_tokens")?.value.intValue), 4);
  } finally {
    settings.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = previous;
    settings.LANGSMITH_TRACING = previousLangSmith;
    await app.close();
    if (!stopped) await stop();
    await new Promise<void>((resolve, reject) => collector.close((error) => (error ? reject(error) : resolve())));
    if (jobId !== undefined) await pool.query("DELETE FROM jobs WHERE id = $1", [jobId]);
    await pool.end();
  }
});
