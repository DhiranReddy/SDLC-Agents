import type { IncomingMessage } from "node:http";
import { LogController, type FastifyInstance, type FastifyPluginCallback } from "fastify";
import { REQUEST_ID_HEADER, requestIdFrom, traceContext } from "./context.js";
import { httpDuration, httpRequests } from "./metrics.js";

/** Fastify constructor options: request ids come from a sane X-Request-Id or are generated, and label every log line. */
export const requestIdOptions = {
  requestIdHeader: false as const,
  logController: new LogController({ requestIdLogLabel: "request_id" }),
  genReqId: (request: IncomingMessage) => requestIdFrom(request.headers[REQUEST_ID_HEADER]),
};

/** Echoes the request id, exposes it to code the request calls (e.g. enqueued jobs) and records HTTP metrics. */
export const observability: FastifyPluginCallback = (app: FastifyInstance, _options, done) => {
  app.addHook("onRequest", (request, reply, next) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    traceContext.run({ request_id: request.id }, next);
  });
  // Body parsing can leave the async context of onRequest, so it is entered again right before the handler.
  app.addHook("preHandler", (request, _reply, next) => {
    traceContext.run({ request_id: request.id }, next);
  });
  app.addHook("onResponse", async (request, reply) => {
    const labels = { method: request.method, route: request.routeOptions.url ?? "unmatched", status: reply.statusCode };
    httpRequests.inc(labels);
    httpDuration.observe(labels, reply.elapsedTime / 1000);
  });
  done();
};
// Apply the hooks to the whole app rather than only this plugin's scope (what fastify-plugin does).
(observability as unknown as Record<symbol, boolean>)[Symbol.for("skip-override")] = true;
