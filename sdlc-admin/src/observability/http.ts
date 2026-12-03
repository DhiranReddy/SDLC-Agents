import type { IncomingMessage } from "node:http";
import { LogController, type FastifyInstance, type FastifyPluginCallback } from "fastify";
import { context, propagation, SpanKind, SpanStatusCode, trace, type Context, type Span } from "@opentelemetry/api";
import { REQUEST_ID_HEADER, requestIdFrom, traceContext, type TraceContext } from "./context.js";
import { httpDuration, httpRequests } from "./metrics.js";
import { safeLogText, safeUrl } from "./redact.js";

declare module "fastify" {
  interface FastifyRequest {
    observation?: { context: Context; span: Span; scope: TraceContext };
  }
}

/** Fastify constructor options: request ids come from a sane X-Request-Id or are generated, and label every log line. */
export const requestIdOptions = {
  requestIdHeader: false as const,
  logController: new LogController({ requestIdLogLabel: "request_id", disableRequestLogging: true }),
  genReqId: (request: IncomingMessage) => requestIdFrom(request.headers[REQUEST_ID_HEADER]),
};

/** Echoes the request id, exposes it to code the request calls (e.g. enqueued jobs) and records HTTP metrics. */
export const observability: FastifyPluginCallback = (app: FastifyInstance, _options, done) => {
  app.addHook("onRequest", (request, reply, next) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    const parent = propagation.extract(context.active(), request.headers);
    const span = trace.getTracer("sdlc-agent").startSpan(`${request.method} ${request.routeOptions.url ?? "unmatched"}`, {
      kind: SpanKind.SERVER,
      attributes: { "http.request.method": request.method, "http.route": request.routeOptions.url ?? "unmatched", "request.id": request.id },
    }, parent);
    const observation = { context: trace.setSpan(parent, span), span, scope: { request_id: request.id, log: request.log } };
    request.observation = observation;
    traceContext.run(observation.scope, () => context.with(observation.context, next));
  });
  // Body parsing can leave the async context of onRequest, so it is entered again right before the handler.
  app.addHook("preHandler", (request, _reply, next) => {
    const observation = request.observation;
    if (observation) traceContext.run(observation.scope, () => context.with(observation.context, next));
    else next();
  });
  app.addHook("onError", async (request, _reply, error) => {
    request.observation?.span.recordException({ name: error.name, message: safeLogText(error.message), stack: error.stack ? safeLogText(error.stack) : undefined });
  });
  app.addHook("onResponse", async (request, reply) => {
    const labels = { method: request.method, route: request.routeOptions.url ?? "unmatched", status: reply.statusCode };
    httpRequests.inc(labels);
    httpDuration.observe(labels, reply.elapsedTime / 1000);
    const observation = request.observation;
    observation?.span.setAttribute("http.response.status_code", reply.statusCode);
    if (reply.statusCode >= 500) observation?.span.setStatus({ code: SpanStatusCode.ERROR });
    const quiet = reply.statusCode < 400 && (request.method === "OPTIONS" || ["/health", "/metrics"].includes(labels.route));
    if (!quiet) {
      const fields = {
        event: "http.completed", ...observation?.scope, log: undefined,
        method: request.method, route: safeUrl(labels.route), status: reply.statusCode,
        outcome: reply.statusCode < 400 ? "success" : "failure", duration_ms: Math.round(reply.elapsedTime * 100) / 100,
      };
      if (reply.statusCode >= 500) request.log.error(fields, "HTTP request failed");
      else if (reply.statusCode === 429) request.log.warn(fields, "HTTP request rate limited");
      else request.log.info(fields, "HTTP request completed");
    }
    observation?.span.end();
  });
  done();
};
// Apply the hooks to the whole app rather than only this plugin's scope (what fastify-plugin does).
(observability as unknown as Record<symbol, boolean>)[Symbol.for("skip-override")] = true;
