import { context, propagation, ROOT_CONTEXT, SpanStatusCode, trace, diag, DiagLogLevel, type Context } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { settings } from "../config.js";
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

export function currentTraceParent(): string | null {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent ?? null;
}

export function restoredTraceParent(parent: string | null): Context {
  return parent ? propagation.extract(ROOT_CONTEXT, { traceparent: parent }) : ROOT_CONTEXT;
}

export async function startTracing(service: "api" | "worker", log: Logger): Promise<() => Promise<void>> {
  const endpoint = settings.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  if (!endpoint) return async () => {};
  const url = new URL(endpoint);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (settings.ENVIRONMENT !== "development" && url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  ) {
    throw new Error("Tracing needs an HTTP(S) collector endpoint without embedded credentials or query parameters; use HTTPS outside local development.");
  }
  const headers: Record<string, string> = {};
  for (const header of settings.OTEL_EXPORTER_OTLP_HEADERS?.split(",") ?? []) {
    const equals = header.indexOf("=");
    if (equals < 1) throw new Error("OTEL_EXPORTER_OTLP_HEADERS must contain comma-separated name=value pairs.");
    headers[header.slice(0, equals).trim()] = decodeURIComponent(header.slice(equals + 1).trim());
  }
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
    traceExporter: new OTLPTraceExporter({ url: endpoint, headers, timeoutMillis: 5000 }),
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
  log.info({ event: "telemetry.started", sample_rate: settings.OTEL_TRACE_SAMPLE_RATE }, "OTLP tracing enabled");
  return async () => {
    setTracer(null);
    await sdk.shutdown();
  };
}
