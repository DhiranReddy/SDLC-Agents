import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { pushRoles } from "../models.js";
import { browserInput, previewInput, previewLink, previewStatus, startPreview, stopPreview, verifyPreview } from "../workspaces/service.js";
import { bearer, errorResponse } from "./auth.js";

const params = z.object({ run_id: z.string().uuid() });
const specific = params.extend({ preview_id: z.string().uuid() });
const preview = z.object({
  id: z.string().uuid(), run_id: z.string().uuid(), commit_sha: z.string(),
  status: z.enum(["starting", "ready", "failed", "stopped", "expired"]),
  command: z.string(), port: z.number(), error: z.string().nullable(), created_at: z.string(), expires_at: z.string(),
  browser_status: z.enum(["running", "passed", "failed"]).nullable(), browser_checked_at: z.string().nullable(),
});
const errors = { 403: errorResponse, 404: errorResponse, 409: errorResponse, 412: errorResponse, 422: errorResponse, 502: errorResponse, 503: errorResponse };
export async function workspaceRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.get("/runs/:run_id/preview", {
    preHandler: authenticate, schema: { tags: ["Live workspace"], security: bearer, params,
      response: { 200: z.object({ enabled: z.boolean(), reason: z.string().nullable(), current: preview.nullable() }), ...errors } },
  }, (request) => previewStatus(currentUser(request), request.params.run_id));
  app.post("/runs/:run_id/preview", {
    preHandler: requireRole(pushRoles), schema: { tags: ["Live workspace"], security: bearer, params, body: previewInput,
      summary: "Explicitly execute the exact published revision in a separate expiring Docker preview", response: { 201: preview, ...errors } },
  }, async (request, reply) => reply.code(201).send(await startPreview(currentUser(request), request.params.run_id, request.body)));
  app.post("/runs/:run_id/preview/:preview_id/stop", {
    preHandler: requireRole(pushRoles), schema: { tags: ["Live workspace"], security: bearer, params: specific, body: z.object({ approved: z.literal(true) }),
      response: { 200: z.object({ stopped: z.literal(true) }), ...errors } },
  }, (request) => stopPreview(currentUser(request), request.params.run_id, request.params.preview_id));
  app.post("/runs/:run_id/preview/:preview_id/link", {
    preHandler: authenticate, schema: { tags: ["Live workspace"], security: bearer, params: specific, body: z.object({}),
      response: { 200: z.object({ url: z.string().url(), expires_in_seconds: z.number() }), ...errors } },
  }, (request) => previewLink(currentUser(request), request.params.run_id, request.params.preview_id));
  app.post("/runs/:run_id/preview/:preview_id/verify", {
    preHandler: requireRole(pushRoles), schema: { tags: ["Live workspace"], security: bearer, params: specific, body: browserInput,
      summary: "Run real desktop/mobile Playwright, console, overflow and axe checks; store private evidence",
      response: { 200: z.object({ passed: z.boolean(), artifacts: z.array(z.object({ id: z.string() })), path: z.string(), origin: z.string(),
        viewports: z.array(z.object({ name: z.string(), width: z.number(), height: z.number(), http_status: z.number().nullable(),
          console_errors: z.array(z.string()), blocked_origins: z.array(z.string()), horizontal_overflow: z.boolean(),
          violations: z.array(z.object({ id: z.string(), impact: z.string().nullable(), description: z.string(), nodes: z.number() })) })) }), ...errors } },
  }, (request) => verifyPreview(currentUser(request), request.params.run_id, request.params.preview_id, request.body));
}
