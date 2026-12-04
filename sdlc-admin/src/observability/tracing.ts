import { context, propagation, ROOT_CONTEXT, SpanStatusCode, trace, diag, DiagLogLevel, type Context } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPTraceExporter as ProtobufTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace";
import { settings, type Settings } from "../config.js";
import { safeLogText } from "./redact.js";
import type { Logger } from "../jobs/queue.js";

export type SpanAttributes = Record<string, string | number | boolean | undefined>;

export interface Tracer {
  startSpan(name: string, attributes: SpanAttributes): { end(error?: unknown): void };
  run?<T>(name: string, attributes: SpanAttributes, work: () => Promise<T>): Promise<T>;
}

let tracer: Tracer | null = null;

export function setTracer(next: Tracer | null): void {
  tracer = next;
}

export async function withSpan<T>(name: string, attributes: SpanAttributes, work: () => Promise<T>): Promise<T> {
  if (!tracer) return work();
  if (tracer.run) return tracer.run(name, attributes, work);
  const span = tracer.startSpan(name, attributes);
  try {
    const result = await work();
    span.end();
    return result;
  } catch (error) {
    span.end(error);
    throw error;
  }
}

export function setSpanAttributes(attributes: SpanAttributes): void {
  const span = trace.getActiveSpan();
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) span?.setAttribute(key, typeof value === "string" ? safeLogText(value) : value);
  }
}

export function markSpanFailed(): void {
  trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR });
}

export function currentTraceParent(): string | null {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent ?? null;
}

export function restoredTraceParent(parent: string | null): Context {
  return parent ? propagation.extract(ROOT_CONTEXT, { traceparent: parent }) : ROOT_CONTEXT;
}

export function traceExportOptions(config: Settings = settings): { destination: "langsmith" | "otlp"; url: string; headers: Record<string, string> } | null {
  if (config.LANGSMITH_TRACING) {
    if (config.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || config.OTEL_EXPORTER_OTLP_HEADERS) {
      throw new Error("Choose LANGSMITH_TRACING or generic OTLP settings, not both. Use an external collector for fan-out.");
    }
    const apiKey = config.LANGSMITH_API_KEY?.trim();
    if (!apiKey || /^<.*>$/.test(apiKey)) throw new Error("LANGSMITH_TRACING requires LANGSMITH_API_KEY in the secret store.");
    if (!config.LANGSMITH_AGENT_ID) throw new Error("LANGSMITH_TRACING requires LANGSMITH_AGENT_ID; create the agent in LangSmith first.");
    const base = new URL(config.LANGSMITH_ENDPOINT);
    if (
      base.username || base.password || base.search || base.hash || base.pathname !== "/" ||
      (base.protocol !== "https:" && !(config.ENVIRONMENT === "development" && base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))
    ) {
      throw new Error("LANGSMITH_ENDPOINT must be an HTTPS API origin without credentials, paths or query parameters (HTTP loopback is allowed in development).");
    }
    return {
      destination: "langsmith",
      url: new URL("/otel/v1/traces", base).href,
      headers: {
        "x-api-key": apiKey,
        "Langsmith-Agent-Id": config.LANGSMITH_AGENT_ID,
        "Langsmith-Agent-Environment": config.LANGSMITH_AGENT_ENVIRONMENT,
        ...(config.LANGSMITH_WORKSPACE_ID ? { "x-tenant-id": config.LANGSMITH_WORKSPACE_ID } : {}),
      },
    };
  }
  const endpoint = config.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  if (!endpoint) return null;
  const url = new URL(endpoint);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (config.ENVIRONMENT !== "development" && url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  ) {
    throw new Error("Tracing needs an HTTP(S) collector endpoint without embedded credentials or query parameters; use HTTPS outside local development.");
  }
  const headers: Record<string, string> = {};
  for (const header of config.OTEL_EXPORTER_OTLP_HEADERS?.split(",") ?? []) {
    const equals = header.indexOf("=");
    if (equals < 1) throw new Error("OTEL_EXPORTER_OTLP_HEADERS must contain comma-separated name=value pairs.");
    headers[header.slice(0, equals).trim()] = decodeURIComponent(header.slice(equals + 1).trim());
  }
  return { destination: "otlp", url: endpoint, headers };
}

const langsmithAttributes = new Set([
  "http.request.method", "http.route", "http.response.status_code",
  "job.attempt", "langsmith.span.kind", "gen_ai.system", "gen_ai.request.model", "gen_ai.tool.name",
  "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.usage.total_tokens",
]);

/** Enforce the external telemetry boundary even for spans created outside withSpan. */
export function metadataOnlyExporter(exporter: SpanExporter, service: "api" | "worker"): SpanExporter {
  const resource = resourceFromAttributes({ "service.name": `sdlc-${service}` });
  return {
    export: (spans, callback) => exporter.export(spans.map((span): ReadableSpan => ({
      name: span.attributes["langsmith.span.kind"] === "llm" ? "model"
        : span.attributes["langsmith.span.kind"] === "tool" ? "tool"
          : span.name.startsWith("job ") ? "job"
            : span.attributes["http.route"] ? "http request"
              : span.name.startsWith("provider ") ? "provider request" : "operation",
      kind: span.kind,
      spanContext: () => {
        const { traceId, spanId, traceFlags } = span.spanContext();
        return { traceId, spanId, traceFlags };
      },
      parentSpanContext: span.parentSpanContext ? {
        traceId: span.parentSpanContext.traceId, spanId: span.parentSpanContext.spanId, traceFlags: span.parentSpanContext.traceFlags,
      } : undefined,
      startTime: span.startTime,
      endTime: span.endTime,
      duration: span.duration,
      ended: span.ended,
      droppedAttributesCount: 0,
      droppedEventsCount: 0,
      droppedLinksCount: 0,
      attributes: Object.fromEntries(Object.entries(span.attributes).filter(([key]) => langsmithAttributes.has(key))
        .map(([key, value]) => [key, typeof value === "string" ? safeLogText(value, 160) : value])),
      events: [],
      links: [],
      status: { code: span.status.code },
      resource,
      instrumentationScope: { name: "sdlc-agent" },
    })), callback),
    shutdown: () => exporter.shutdown(),
    ...(exporter.forceFlush ? { forceFlush: () => exporter.forceFlush!() } : {}),
  };
}

export async function startTracing(service: "api" | "worker", log: Logger): Promise<() => Promise<void>> {
  const options = traceExportOptions();
  if (!options) return async () => {};
  process.env.OTEL_TRACES_SAMPLER ??= "parentbased_traceidratio";
  process.env.OTEL_TRACES_SAMPLER_ARG ??= String(settings.OTEL_TRACE_SAMPLE_RATE);
  diag.setLogger(
    {
      error: () =>
        log.error(
          { event: "telemetry.export.failed", error_code: "TRACE_EXPORT_FAILED", action: "Check collector availability and its configured authentication." },
          "Trace export failed",
        ),
      warn: () => {},
      info: () => {},
      debug: () => {},
      verbose: () => {},
    },
    DiagLogLevel.ERROR,
  );
  const sdk = new NodeSDK({
    serviceName: `sdlc-${service}`,
    traceExporter: options.destination === "langsmith"
      ? metadataOnlyExporter(new ProtobufTraceExporter({ url: options.url, headers: options.headers, timeoutMillis: 5000 }), service)
      : new OTLPTraceExporter({ url: options.url, headers: options.headers, timeoutMillis: 5000 }),
    autoDetectResources: false,
    metricReaders: [],
    logRecordProcessors: [],
  });
  sdk.start();
  const native = trace.getTracer("sdlc-agent");
  setTracer({
    startSpan: (name) => {
      const span = native.startSpan(name);
      return { end: () => span.end() };
    },
    run: (name, attributes, work) => {
      const safe: Record<string, string | number | boolean> = {};
      for (const [key, value] of Object.entries(attributes)) if (value !== undefined) safe[key] = typeof value === "string" ? safeLogText(value) : value;
      return native.startActiveSpan(name, { attributes: safe }, async (span) => {
        try {
          return await work();
        } catch (error) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          span.recordException({
            name: error instanceof Error ? error.name : "Error",
            message: safeLogText(error instanceof Error ? error.message : String(error)),
          });
          throw error;
        } finally {
          span.end();
        }
      });
    },
  });
  log.info({ event: "telemetry.started", destination: options.destination, sample_rate: settings.OTEL_TRACE_SAMPLE_RATE }, "OTLP tracing enabled");
  return async () => {
    setTracer(null);
    await sdk.shutdown();
  };
}
