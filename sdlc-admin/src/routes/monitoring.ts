import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles, memberRoles } from "../models.js";
import {
  approveMonitoringProposal, getMonitoringConfig, ingestMonitoringAlert, listMonitoringProposals,
  rejectMonitoringProposal, rotateMonitoringSecret, setMonitoringConfig,
} from "../monitoring/service.js";
import { bearer, errorResponse } from "./auth.js";

const projectParams = z.object({ project_id: z.string().uuid() });
const proposalParams = projectParams.extend({ proposal_id: z.string().uuid() });
const config = z.object({ enabled: z.boolean(), configured: z.boolean() });
const alert = z.object({
  source: z.string().trim().min(1).max(100),
  service: z.string().trim().min(1).max(200),
  environment: z.string().trim().min(1).max(100),
  observedAt: z.string().datetime({ offset: true }),
  severity: z.string().trim().min(1).max(50),
  summary: z.string().trim().min(1).max(2000),
});
const webhook = alert.extend({
  delivery_id: z.string().trim().min(1).max(200),
  release_id: z.string().uuid().optional(),
}).strict();
const proposal = z.object({
  id: z.string().uuid(), status: z.enum(["pending", "approving", "started", "rejected"]),
  alert, release_id: z.string().uuid().nullable(), correlation: z.enum(["explicit", "candidate", "none"]),
  run_id: z.string().uuid().nullable(), release_version: z.string().nullable(),
  created_at: z.string(), reviewed_at: z.string().nullable(),
});

export async function monitoringRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.get("/projects/:project_id/monitoring", {
    preHandler: authenticate,
    schema: { tags: ["Monitoring"], security: bearer, params: projectParams, response: { 200: config, 404: errorResponse } },
  }, async (request) => getMonitoringConfig(currentUser(request), request.params.project_id));

  app.put("/projects/:project_id/monitoring", {
    preHandler: requireRole(adminRoles),
    schema: { tags: ["Monitoring"], security: bearer, params: projectParams, body: z.object({ enabled: z.boolean() }).strict(),
      response: { 200: config, 403: errorResponse, 404: errorResponse } },
  }, async (request) => setMonitoringConfig(currentUser(request), request.params.project_id, request.body.enabled));

  app.post("/projects/:project_id/monitoring/secret", {
    preHandler: requireRole(adminRoles),
    schema: { tags: ["Monitoring"], security: bearer, params: projectParams,
      response: { 200: z.object({ secret: z.string() }), 403: errorResponse, 404: errorResponse } },
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return rotateMonitoringSecret(currentUser(request), request.params.project_id);
  });

  app.post("/webhooks/monitoring/:project_id", {
    bodyLimit: 8192,
    schema: {
      tags: ["Monitoring"], params: projectParams, body: webhook,
      description: "Generic normalized webhook; authenticate with the project secret as a Bearer token. Creates proposals only.",
      response: { 200: z.object({ proposal_id: z.string().uuid(), duplicate: z.boolean() }), 401: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => ingestMonitoringAlert(request.params.project_id, request.headers.authorization, request.body));

  app.get("/projects/:project_id/monitoring/proposals", {
    preHandler: authenticate,
    schema: { tags: ["Monitoring"], security: bearer, params: projectParams,
      response: { 200: z.object({ items: z.array(proposal) }), 404: errorResponse } },
  }, async (request) => listMonitoringProposals(currentUser(request), request.params.project_id));

  app.post("/projects/:project_id/monitoring/proposals/:proposal_id/approve", {
    preHandler: requireRole(memberRoles),
    schema: { tags: ["Monitoring"], security: bearer, params: proposalParams, body: z.object({ approved: z.literal(true) }).strict(),
      response: { 200: z.object({ proposal_id: z.string().uuid(), run_id: z.string().uuid(), status: z.literal("started") }),
        403: errorResponse, 404: errorResponse, 409: errorResponse, 429: errorResponse } },
  }, async (request) => approveMonitoringProposal(currentUser(request), request.params.project_id, request.params.proposal_id));

  app.post("/projects/:project_id/monitoring/proposals/:proposal_id/reject", {
    preHandler: requireRole(memberRoles),
    schema: { tags: ["Monitoring"], security: bearer, params: proposalParams, body: z.object({ rejected: z.literal(true) }).strict(),
      response: { 200: z.object({ proposal_id: z.string().uuid(), status: z.literal("rejected") }),
        403: errorResponse, 404: errorResponse, 409: errorResponse } },
  }, async (request) => rejectMonitoringProposal(currentUser(request), request.params.project_id, request.params.proposal_id));
}
