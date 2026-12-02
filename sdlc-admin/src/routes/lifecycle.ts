import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { memberRoles, pushRoles } from "../models.js";
import {
  getPullRequestFeedback,
  listHealthEvidence,
  listReleaseEvidence,
  recordHealthEvidence,
  recordReleaseEvidence,
  startReviewFollowUp,
  syncRunTicket,
} from "../lifecycle/service.js";
import { bearer, errorResponse } from "./auth.js";

const runParams = z.object({ run_id: z.string().uuid() });
const projectParams = z.object({ project_id: z.string().uuid() });
const isoDateTime = z.string().datetime({ offset: true });

const feedbackItem = z.object({
  kind: z.enum(["review", "comment"]),
  author: z.string().nullable(),
  body: z.string(),
  path: z.string().nullable(),
  line: z.number().nullable(),
  created_at: z.string().nullable(),
  url: z.string().nullable(),
});

const releaseStatuses = ["succeeded", "failed", "rolled_back"] as const;
const healthStatuses = ["healthy", "degraded", "unhealthy", "unknown"] as const;

const releaseEvidence = z.object({
  id: z.string().uuid(),
  version: z.string(),
  environment: z.string(),
  status: z.enum(releaseStatuses),
  commit_sha: z.string().nullable(),
  deployment_url: z.string().nullable(),
  released_at: isoDateTime,
  created_at: isoDateTime,
  recorded_by: z.string().nullable(),
});

const healthEvidence = z.object({
  id: z.string().uuid(),
  release_id: z.string().uuid().nullable(),
  service: z.string(),
  status: z.enum(healthStatuses),
  summary: z.string(),
  observed_at: isoDateTime,
  created_at: isoDateTime,
  recorded_by: z.string().nullable(),
});

export async function lifecycleRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/runs/:run_id/review-feedback",
    {
      preHandler: authenticate,
      schema: {
        tags: ["Fix runs"],
        summary: "Read external pull-request review feedback",
        description:
          "Reads GitHub reviews/inline comments or Azure Repos pull-request threads using the project's connected OAuth account. This does not write to the provider.",
        security: bearer,
        params: runParams,
        response: {
          200: z.object({ run_id: z.string().uuid(), pull_request_number: z.number(), items: z.array(feedbackItem) }),
          404: errorResponse,
          412: errorResponse,
        },
      },
    },
    async (request) => getPullRequestFeedback(currentUser(request), request.params.run_id),
  );

  app.post(
    "/runs/:run_id/follow-up",
    {
      preHandler: requireRole(memberRoles),
      schema: {
        tags: ["Fix runs"],
        summary: "Start an approved fix using current pull-request review feedback",
        description:
          "Requires approved: true. By default starts a separate branch. With update_existing: true, a caller with push permission approves a checked, lease-protected fast-forward update of the original same-repository PR branch. A changed head stops publication. Does not reply to reviews.",
        security: bearer,
        params: runParams,
        body: z.object({ approved: z.literal(true), update_existing: z.boolean().default(false) }),
        response: {
          202: z.object({
            run_id: z.string().uuid(),
            project: z.string(),
            ticket_id: z.string(),
            ticket_title: z.string(),
            base_branch: z.string(),
            source_run_id: z.string().uuid(),
            review_feedback_count: z.number(),
          }),
          403: errorResponse,
          404: errorResponse,
          409: errorResponse,
          412: errorResponse,
        },
      },
    },
    async (request, reply) => reply.code(202).send(await startReviewFollowUp(currentUser(request), request.params.run_id, request.body.approved, undefined, request.body.update_existing)),
  );

  app.post(
    "/runs/:run_id/ticket-sync",
    {
      preHandler: requireRole(pushRoles),
      schema: {
        tags: ["Ticket system"],
        summary: "Post an explicitly approved comment and/or status change to a run's ticket",
        description:
          "Writes only after approved: true. Jira status uses an available transition with the supplied name; Azure Boards writes System.State. Contributors cannot sync external tickets.",
        security: bearer,
        params: runParams,
        body: z
          .object({
            approved: z.literal(true),
            comment: z.string().trim().min(1).max(8000).optional(),
            status: z.string().trim().min(1).max(100).optional(),
          })
          .refine((body) => body.comment !== undefined || body.status !== undefined, {
            message: "Provide a comment, a status, or both",
          }),
        response: {
          200: z.object({
            run_id: z.string().uuid(),
            ticket_id: z.string(),
            provider: z.enum(["jira", "azure_boards"]),
            comment_posted: z.boolean(),
            status: z.string().nullable(),
          }),
          403: errorResponse,
          404: errorResponse,
          409: errorResponse,
          412: errorResponse,
        },
      },
    },
    async (request) => syncRunTicket(currentUser(request), request.params.run_id, request.body),
  );

  app.get(
    "/projects/:project_id/releases",
    {
      preHandler: authenticate,
      schema: {
        tags: ["Lifecycle evidence"],
        summary: "List recorded deployment release evidence",
        description: "Returns up to 100 manually recorded release outcomes. This endpoint does not deploy or query a cloud provider.",
        security: bearer,
        params: projectParams,
        response: { 200: z.object({ items: z.array(releaseEvidence) }), 404: errorResponse },
      },
    },
    async (request) => ({ items: await listReleaseEvidence(currentUser(request).org_id, request.params.project_id) }),
  );

  app.post(
    "/projects/:project_id/releases",
    {
      preHandler: requireRole(pushRoles),
      schema: {
        tags: ["Lifecycle evidence"],
        summary: "Record deployment release evidence",
        description: "Stores an operator-reported release outcome for tracking only. It does not provision, deploy, roll back, or call any cloud provider.",
        security: bearer,
        params: projectParams,
        body: z.object({
          version: z.string().trim().min(1).max(200),
          environment: z.string().trim().min(1).max(100),
          status: z.enum(releaseStatuses),
          commit_sha: z
            .string()
            .regex(/^[0-9a-fA-F]{40}([0-9a-fA-F]{24})?$/)
            .optional(),
          deployment_url: z
            .string()
            .url()
            .refine((value) => value.startsWith("https://"), "deployment_url must use https")
            .optional(),
          released_at: isoDateTime,
        }),
        response: { 201: releaseEvidence, 403: errorResponse, 404: errorResponse },
      },
    },
    async (request, reply) => reply.code(201).send(await recordReleaseEvidence(currentUser(request), request.params.project_id, request.body)),
  );

  app.get(
    "/projects/:project_id/health-evidence",
    {
      preHandler: authenticate,
      schema: {
        tags: ["Lifecycle evidence"],
        summary: "List recorded operational health evidence",
        description: "Returns up to 100 manually recorded health observations; no probes are executed and no monitoring provider is queried.",
        security: bearer,
        params: projectParams,
        response: { 200: z.object({ items: z.array(healthEvidence) }), 404: errorResponse },
      },
    },
    async (request) => ({ items: await listHealthEvidence(currentUser(request).org_id, request.params.project_id) }),
  );

  app.post(
    "/projects/:project_id/health-evidence",
    {
      preHandler: requireRole(pushRoles),
      schema: {
        tags: ["Lifecycle evidence"],
        summary: "Record operational health evidence",
        description: "Stores an operator-reported observation for tracking only. It does not run health checks or query an external monitoring system.",
        security: bearer,
        params: projectParams,
        body: z.object({
          release_id: z.string().uuid().optional(),
          service: z.string().trim().min(1).max(200),
          status: z.enum(healthStatuses),
          summary: z.string().trim().min(1).max(4000),
          observed_at: isoDateTime,
        }),
        response: { 201: healthEvidence, 403: errorResponse, 404: errorResponse },
      },
    },
    async (request, reply) => reply.code(201).send(await recordHealthEvidence(currentUser(request), request.params.project_id, request.body)),
  );
}
