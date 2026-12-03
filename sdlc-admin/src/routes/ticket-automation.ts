import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles, memberRoles } from "../models.js";
import {
  approveTicketAutomationProposal,
  getTicketAutomationConfig,
  listTicketAutomationProposals,
  rejectTicketAutomationProposal,
  saveTicketAutomationConfig,
} from "../ticket-automation/service.js";
import { bearer, errorResponse } from "./auth.js";

const ticketSummary = z.object({
  provider: z.enum(["jira", "azure_boards"]),
  ticket_id: z.string(),
  url: z.string().nullable(),
  title: z.string(),
  type: z.string().nullable(),
  status: z.string().nullable(),
  priority: z.string().nullable(),
  severity: z.string().nullable(),
  assignee: z.string().nullable(),
  reporter: z.string().nullable(),
  labels: z.array(z.string()),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
  description: z.string().nullable(),
  acceptance_criteria: z.string().nullable(),
  steps_to_reproduce: z.string().nullable(),
  comments: z.array(z.object({ author: z.string().nullable(), created_at: z.string().nullable(), body: z.string() })),
  attachments: z.array(z.unknown()),
  related: z.array(z.unknown()),
  raw: z.record(z.string(), z.unknown()),
});

const proposalOut = z.object({
  id: z.string().uuid(),
  org_id: z.string().uuid(),
  project_id: z.string().uuid(),
  project_name: z.string(),
  integration_id: z.string().uuid(),
  provider: z.enum(["jira", "azure_boards"]),
  external_id: z.string(),
  trigger_label: z.string(),
  content_hash: z.string(),
  ticket_snapshot: ticketSummary,
  source_delivery_id: z.string(),
  status: z.enum(["pending", "approving", "started", "rejected", "stale"]),
  run_id: z.string().uuid().nullable(),
  approved_by_id: z.string().uuid().nullable(),
  rejected_by_id: z.string().uuid().nullable(),
  created_at: z.string(),
  reviewed_at: z.string().nullable(),
  approved_by_email: z.string().nullable(),
  rejected_by_email: z.string().nullable(),
  start_roles: z.array(z.string()).nullable(),
});

export async function ticketAutomationRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/projects/:project_id/ticket-automation", {
    preHandler: authenticate,
    schema: {
      tags: ["Ticket automation"],
      summary: "Read a project's ticket automation trigger",
      security: bearer,
      params: z.object({ project_id: z.string().uuid() }),
      response: { 200: z.object({ config: z.object({ enabled: z.boolean(), trigger_label: z.string() }), ticket_provider: z.enum(["jira", "azure_boards"]).nullable() }) },
    },
  }, async (request) => getTicketAutomationConfig(currentUser(request).org_id, request.params.project_id));

  app.put("/projects/:project_id/ticket-automation", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: ["Ticket automation"],
      summary: "Configure a project's ticket-triggered proposal label",
      description: "Only a Super admin can enable this trigger. Inbound ticket events create reviewable proposals only; they never start model work.",
      security: bearer,
      params: z.object({ project_id: z.string().uuid() }),
      body: z.object({ enabled: z.boolean(), trigger_label: z.string().trim().min(1).max(100) }),
      response: {
        200: z.object({ config: z.object({ enabled: z.boolean(), trigger_label: z.string() }), ticket_provider: z.enum(["jira", "azure_boards"]).nullable() }),
        403: errorResponse, 404: errorResponse, 412: errorResponse,
      },
    },
  }, async (request) => saveTicketAutomationConfig(currentUser(request), request.params.project_id, request.body));

  app.get("/ticket-automation/proposals", {
    preHandler: authenticate,
    schema: {
      tags: ["Ticket automation"],
      summary: "List proposals in the current team's approval inbox",
      security: bearer,
      querystring: z.object({ status: z.enum(["pending", "approving", "started", "rejected", "stale"]).optional() }),
      response: { 200: z.object({ items: z.array(proposalOut) }) },
    },
  }, async (request) => listTicketAutomationProposals(currentUser(request), request.query.status ? [request.query.status] : undefined));

  app.post("/ticket-automation/proposals/:proposal_id/approve", {
    preHandler: requireRole(memberRoles),
    schema: {
      tags: ["Ticket automation"],
      summary: "Explicitly approve a reviewed ticket proposal and start a normal fix run",
      description: "Requires a fresh ticket read matching the reviewed snapshot. A changed ticket is made stale and requires a new review. Project start-role, budget, concurrency and run constraints remain enforced.",
      security: bearer,
      params: z.object({ proposal_id: z.string().uuid() }),
      response: {
        200: z.object({ proposal_id: z.string().uuid(), run_id: z.string().uuid(), status: z.literal("started") }),
        403: errorResponse, 404: errorResponse, 409: errorResponse, 412: errorResponse, 429: errorResponse,
      },
    },
  }, async (request) => approveTicketAutomationProposal(currentUser(request), request.params.proposal_id));

  app.post("/ticket-automation/proposals/:proposal_id/reject", {
    preHandler: requireRole(memberRoles),
    schema: {
      tags: ["Ticket automation"],
      summary: "Reject a pending ticket automation proposal",
      security: bearer,
      params: z.object({ proposal_id: z.string().uuid() }),
      response: {
        200: z.object({ proposal_id: z.string().uuid(), status: z.literal("rejected") }),
        403: errorResponse, 404: errorResponse, 409: errorResponse,
      },
    },
  }, async (request) => rejectTicketAutomationProposal(currentUser(request), request.params.proposal_id));
}
