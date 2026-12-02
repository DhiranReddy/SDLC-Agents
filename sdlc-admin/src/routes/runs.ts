import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { memberRoles, pullRequestRoles, pushRoles } from "../models.js";
import { cancelRun, closePullRequest, getRun, listRunEvents, listRuns, pushPreparedRun, raisePullRequest, startFix } from "../runs/service.js";
import { runStatus } from "../runs/events.js";
import { userRequestKinds } from "../tickets/common.js";
import { bearer, errorResponse } from "./auth.js";

const TAG = "Fix runs";
const runStatuses = ["queued", "cloning", "preparing", "fixing", "verifying", "pushing", "needs_input", "prepared", "ready_for_test", "failed", "cancelled", "pr_raised", "merged", "closed"] as const;
const runParams = z.object({ run_id: z.string().uuid() });
const sseHeaders = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

function pendingHeaders(headers: Record<string, unknown>): Record<string, string | number | string[]> {
  return Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)) as Record<string, string | number | string[]>;
}

const checkOut = z.object({
  name: z.string(),
  status: z.string(),
  command: z.string().nullable(),
  exit_code: z.number().nullable(),
  duration_seconds: z.number(),
  output: z.string(),
});
const runOut = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  project_name: z.string(),
  status: z.enum(runStatuses),
  ticket: z.object({
    id: z.string(),
    title: z.string(),
    url: z.string().nullable(),
    status: z.string().nullable(),
    acceptance_criteria: z.string().nullable(),
    source: z.enum(["ticket", "user_request"]),
    request: z.object({
      kind: z.enum(userRequestKinds),
      description: z.string(),
    }).nullable(),
  }),
  instructions: z.string().nullable(),
  model_id: z.string().nullable(),
  base_branch: z.string(),
  branch: z.string().nullable(),
  commit_sha: z.string().nullable(),
  attempts: z.number(),
  summary: z.string().nullable(),
  root_cause: z.string().nullable(),
  test_instructions: z.string().nullable(),
  changed_files: z.array(z.object({ path: z.string(), added: z.number(), removed: z.number() })),
  check_results: z.array(checkOut),
  pr_url: z.string().nullable(),
  pr_number: z.number().nullable(),
  error: z.string().nullable(),
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }),
  chat_session_id: z.string().uuid().nullable(),
  requested_by_id: z.string().uuid().nullable(),
  requested_by: z.object({ email: z.string(), name: z.string().nullable() }).nullable(),
  pushed_by_email: z.string().nullable(),
  pr_raised_by_email: z.string().nullable(),
  pr_closed_by_email: z.string().nullable(),
  has_saved_fix: z.boolean(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});

export async function runRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/runs", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Fix list (dashboard)",
      security: bearer,
      querystring: z.object({
        project_id: z.string().uuid().optional(),
        status: z.enum(runStatuses).optional(),
        mine: z.enum(["true", "false"]).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      response: { 200: z.object({ items: z.array(runOut) }) },
    },
  }, async (request) => {
    const user = currentUser(request);
    const { mine, ...filters } = request.query;
    return { items: await listRuns(user.org_id, { ...filters, requested_by_id: mine === "true" ? user.id : undefined }) };
  });

  const startRunBody = z.union([
    z.object({
      project_id: z.string().uuid(),
      ticket_id: z.string().trim().min(1).max(50),
      instructions: z.string().max(8000).optional(),
    }),
    z.object({
      project_id: z.string().uuid(),
      user_request: z.object({
        title: z.string().trim().min(1).max(200),
        description: z.string().trim().min(1).max(8000),
        kind: z.enum(userRequestKinds),
        acceptance_criteria: z.array(z.string().trim().min(1).max(1000)).max(20).optional(),
      }),
      instructions: z.string().max(8000).optional(),
    }),
  ]);
  app.post("/runs", {
    preHandler: requireRole(memberRoles),
    schema: {
      tags: [TAG],
      summary: "Start code work for a ticket or direct user request",
      description: "Any team member. A ticket integration is optional. Contributors' changes stop at status `prepared` (checked and saved, not pushed); a Solution developer or Super admin pushes them with POST /runs/{id}/push.",
      security: bearer,
      body: startRunBody,
      response: {
        202: z.object({ run_id: z.string().uuid(), project: z.string(), ticket_id: z.string(), ticket_title: z.string(), base_branch: z.string() }),
        402: errorResponse,
        404: errorResponse,
        409: errorResponse,
        412: errorResponse,
        429: errorResponse,
      },
    },
  }, async (request, reply) => reply.code(202).send(await startFix(currentUser(request), request.body)));

  app.get("/runs/:run_id", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "Run detail: status, branch, changes, checks, summary", security: bearer, params: runParams, response: { 200: runOut, 404: errorResponse } },
  }, async (request) => getRun(currentUser(request).org_id, request.params.run_id));

  app.get("/runs/:run_id/events", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Run timeline",
      security: bearer,
      params: runParams,
      querystring: z.object({ after_id: z.coerce.number().int().min(0).default(0) }),
      response: {
        200: z.object({ items: z.array(z.object({ id: z.number(), step: z.string(), level: z.string(), message: z.string(), data: z.unknown(), created_at: z.string() })) }),
        404: errorResponse,
      },
    },
  }, async (request) => ({ items: await listRunEvents(currentUser(request).org_id, request.params.run_id, request.query.after_id) }));

  app.get("/runs/:run_id/events/stream", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Stream run activity as resumable Server-Sent Events",
      description: "Use a fetch-based EventSource with a bearer token. Resume with after_id; progress events carry the numeric event id.",
      security: bearer,
      params: runParams,
      querystring: z.object({ after_id: z.coerce.number().int().min(0).default(0) }),
    },
  }, async (request, reply) => {
    const user = currentUser(request);
    const { run_id: runId } = request.params;
    let afterId = request.query.after_id;
    await getRun(user.org_id, runId);
    reply.hijack();
    reply.raw.writeHead(200, { ...pendingHeaders(reply.getHeaders()), ...sseHeaders });
    let closed = false;
    reply.raw.on("close", () => { closed = true; });
    let idle = 0;
    while (!closed && !reply.raw.destroyed) {
      try {
        const events = await listRunEvents(user.org_id, runId, afterId);
        for (const event of events) {
          afterId = event.id;
          reply.raw.write(`event: progress\nid: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
        }
        idle = events.length ? 0 : idle + 1;
        if (idle >= 15) {
          idle = 0;
          reply.raw.write(": keepalive\n\n");
        }
        const status = await runStatus(runId);
        if (status && !["queued", "cloning", "preparing", "fixing", "verifying", "pushing"].includes(status)) {
          reply.raw.write(`event: complete\ndata: ${JSON.stringify({ status })}\n\n`);
          break;
        }
      } catch (error) {
        request.log.warn({ err: error, run_id: runId }, "run event stream poll failed");
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!reply.raw.destroyed) reply.raw.end();
  });

  app.post("/runs/:run_id/cancel", {
    preHandler: requireRole(memberRoles),
    schema: { tags: [TAG], summary: "Cancel a run in progress", description: "Contributors can cancel only their own runs.", security: bearer, params: runParams, response: { 200: runOut, 403: errorResponse, 404: errorResponse, 409: errorResponse } },
  }, async (request) => cancelRun(currentUser(request), request.params.run_id));

  app.post("/runs/:run_id/push", {
    preHandler: requireRole(pushRoles),
    schema: {
      tags: [TAG],
      summary: "Push a fix a contributor prepared (by run id)",
      description: "Solution developer or Super admin. Re-applies the saved, checked change to a fresh clone and pushes the feature branch; the AI does not run again.",
      security: bearer,
      params: runParams,
      response: { 200: runOut, 403: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => pushPreparedRun(currentUser(request), request.params.run_id));

  app.post("/runs/:run_id/pull-request", {
    preHandler: requireRole(pullRequestRoles),
    schema: {
      tags: [TAG],
      summary: "Raise the pull request into the base branch (one click, after testing)",
      description: "Super admin only.",
      security: bearer,
      params: runParams,
      response: { 200: z.object({ pr_url: z.string(), pr_number: z.number().nullable(), already_raised: z.boolean() }), 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => raisePullRequest(currentUser(request), request.params.run_id));

  app.post("/runs/:run_id/close-pull-request", {
    preHandler: requireRole(pullRequestRoles),
    schema: {
      tags: [TAG],
      summary: "Close (abandon) a pull request SDLC Agent raised, without merging",
      description: "Super admin only, and only for pull requests raised by SDLC Agent for this team. The branch is kept.",
      security: bearer,
      params: runParams,
      response: { 200: runOut, 403: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => closePullRequest(currentUser(request), request.params.run_id));
}
