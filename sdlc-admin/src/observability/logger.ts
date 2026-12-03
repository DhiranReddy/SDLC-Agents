import pino, { type DestinationStream, type Logger } from "pino";
import { readFileSync } from "node:fs";
import { trace, isSpanContextValid } from "@opentelemetry/api";
import { settings } from "../config.js";
import { traceContext } from "./context.js";
import { safeLogRecord, safeLogText, safeLogValue } from "./redact.js";

const metadata: unknown = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
if (!metadata || typeof metadata !== "object" || !("version" in metadata) || typeof metadata.version !== "string" || !metadata.version) {
  throw new Error("Application package metadata must include a version for operational logging.");
}
const appVersion = metadata.version;
// Keep API/database contracts unchanged; normalize operational metadata only at output.
const contextNames: Record<string, string> = {
  request_id: "requestId",
  job_id: "jobId",
  run_id: "runId",
  project_id: "projectId",
  team_id: "teamId",
  user_id: "userId",
  trace_id: "traceId",
  span_id: "spanId",
  error_id: "errorId",
  related_request_id: "relatedRequestId",
  error_code: "errorCode",
  duration_ms: "durationMs",
  retry_in_seconds: "retryInSeconds",
  upstream_status: "upstreamStatus",
};

function formatLine(line: string): string {
  const record = safeLogRecord(JSON.parse(line));
  if (typeof record.event !== "string" || !record.event) record.event = "application.log";
  for (const [source, target] of Object.entries(contextNames)) {
    if (source in record) {
      record[target] = record[source];
      delete record[source];
    }
  }
  if (record.event === "http.completed") {
    record.path = record.route;
    record.statusCode = record.status;
    delete record.route;
    delete record.status;
  }
  return `${JSON.stringify(record)}\n`;
}

export function createLogger(service: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level: settings.LOG_LEVEL,
      base: { service, component: service, environment: settings.ENVIRONMENT, release: settings.APP_RELEASE ?? settings.GIT_SHA ?? appVersion },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }), log: safeLogRecord, bindings: safeLogRecord },
      serializers: { err: safeLogValue, msg: (message: unknown) => (typeof message === "string" ? safeLogText(message) : message) },
      hooks: {
        // Pino intentionally skips the parent's bindings formatter on child loggers.
        streamWrite: formatLine,
      },
      mixin: () => {
        const scope = traceContext.getStore();
        const span = trace.getActiveSpan()?.spanContext();
        return {
          event: "application.log",
          request_id: scope?.request_id,
          job_id: scope?.job_id,
          run_id: scope?.run_id,
          project_id: scope?.project_id,
          team_id: scope?.team_id,
          user_id: scope?.user_id,
          ...(span && isSpanContextValid(span) ? { trace_id: span.traceId, span_id: span.spanId } : {}),
        };
      },
    },
    destination,
  );
}

let fallback: Logger | undefined;
export function currentLogger() {
  return traceContext.getStore()?.log ?? (fallback ??= createLogger("api"));
}
