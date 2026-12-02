import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles, pushRoles } from "../models.js";
import {
  approveDeliveryAction,
  cancelDeliveryRequest,
  deliveryConfigSchema,
  deliveryInputSchema,
  getDeliveryConfig,
  listDeliveryActions,
  refreshDeliveryAction,
  requestDeliveryAction,
  saveDeliveryConfig,
} from "../lifecycle/delivery.js";
import { bearer, errorResponse } from "./auth.js";

const projectParams = z.object({ project_id: z.string().uuid() });
const actionParams = projectParams.extend({ action_id: z.string().uuid() });
const actionOut = deliveryInputSchema.extend({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  workflow_id: z.string(),
  workflow_ref: z.string(),
  workflow_sha: z.string(),
  status: z.enum(["pending", "dispatching", "queued", "in_progress", "completed", "unknown", "cancelled"]),
  provider_run_id: z.string().nullable(),
  provider_url: z.string().nullable(),
  conclusion: z.string().nullable(),
  error: z.string().nullable(),
  requested_by_id: z.string().uuid().nullable(),
  approved_by_id: z.string().uuid().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
const tags = ["Delivery workflows"];
const errors = { 400: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse, 412: errorResponse, 502: errorResponse };
const configOut = z.object({ config: deliveryConfigSchema.nullable(), revision: z.number() });

export async function deliveryRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.get(
    "/projects/:project_id/delivery-config",
    {
      preHandler: authenticate,
      schema: {
        tags,
        security: bearer,
        params: projectParams,
        summary: "Read approved delivery workflow configuration",
        response: { 200: configOut, ...errors },
      },
    },
    async (request) => getDeliveryConfig(currentUser(request).org_id, request.params.project_id),
  );
  app.put(
    "/projects/:project_id/delivery-config",
    {
      preHandler: requireRole(adminRoles),
      schema: {
        tags,
        security: bearer,
        params: projectParams,
        body: deliveryConfigSchema,
        summary: "Configure a trusted GitHub Actions delivery workflow",
        description: "Super admin only. The workflow runs from the project base branch. GitHub protected environments should enforce deployment permissions.",
        response: { 200: configOut, ...errors },
      },
    },
    async (request) => saveDeliveryConfig(currentUser(request), request.params.project_id, request.body),
  );
  app.get(
    "/projects/:project_id/delivery-actions",
    {
      preHandler: authenticate,
      schema: {
        tags,
        security: bearer,
        params: projectParams,
        summary: "List delivery requests and provider-reported workflow outcomes",
        response: { 200: z.object({ items: z.array(actionOut) }), ...errors },
      },
    },
    async (request) => ({ items: await listDeliveryActions(currentUser(request).org_id, request.params.project_id) }),
  );
  app.post(
    "/projects/:project_id/delivery-actions",
    {
      preHandler: requireRole(pushRoles),
      schema: {
        tags,
        security: bearer,
        params: projectParams,
        body: deliveryInputSchema,
        summary: "Request deployment, rollback or health-check execution",
        description:
          "Creates a pending request only. No workflow runs until a Super admin explicitly approves it. The target commit must be on base-branch history.",
        response: { 201: actionOut, ...errors },
      },
    },
    async (request, reply) => reply.code(201).send(await requestDeliveryAction(currentUser(request), request.params.project_id, request.body)),
  );
  app.post(
    "/projects/:project_id/delivery-actions/:action_id/approve",
    {
      preHandler: requireRole(adminRoles),
      schema: {
        tags,
        security: bearer,
        params: actionParams,
        body: z.object({ approved: z.literal(true) }),
        summary: "Approve and dispatch a delivery workflow exactly once per request",
        description: "May trigger billable GitHub Actions jobs and change the selected environment. Uncertain dispatches are never automatically retried.",
        response: { 200: actionOut, ...errors },
      },
    },
    async (request) => approveDeliveryAction(currentUser(request), request.params.project_id, request.params.action_id, request.body.approved),
  );
  app.post(
    "/projects/:project_id/delivery-actions/:action_id/refresh",
    {
      preHandler: requireRole(pushRoles),
      schema: {
        tags,
        security: bearer,
        params: actionParams,
        summary: "Refresh the correlated workflow's status without dispatching again",
        response: { 200: actionOut, ...errors },
      },
    },
    async (request) => refreshDeliveryAction(currentUser(request), request.params.project_id, request.params.action_id),
  );
  app.post(
    "/projects/:project_id/delivery-actions/:action_id/cancel",
    {
      preHandler: requireRole(adminRoles),
      schema: {
        tags,
        security: bearer,
        params: actionParams,
        summary: "Cancel an undispatched pending delivery request",
        response: { 200: actionOut, ...errors },
      },
    },
    async (request) => cancelDeliveryRequest(currentUser(request), request.params.project_id, request.params.action_id),
  );
}
