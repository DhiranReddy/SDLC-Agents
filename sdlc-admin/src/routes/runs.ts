import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles, memberRoles, pullRequestRoles, pushRoles } from "../models.js";
import { cancelRun, closePullRequest, getRun, getRunDiff, listRunEvents, listRuns, pushPreparedRun, raisePullRequest, retryRun, startFix } from "../runs/service.js";
import { runStatus } from "../runs/events.js";
import { listRecoveryRuns, recoveryHistory, stopAbandonedRun } from "../runs/recovery.js";
import { getTeamReview, submitTeamReview } from "../runs/team-review.js";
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
  review_revision: z.string().nullable(),
  review_status: z.enum(["pending", "approved", "changes_requested"]).nullable(),
  requirements_evidence: z.object({
    truncated: z.boolean(),
    items: z.array(z.object({
      criterion: z.string(), status: z.enum(["unaddressed", "claimed", "evidence_recorded", "not_met"]),
      explanation: z.string().nullable(), implementation_paths: z.array(z.string()), test_paths: z.array(z.string()),
      test_check: z.enum(["passed", "failed", "not_run"]),
    })),
  }),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});

const recoveryRunOut = z.object({
  id: z.string().uuid(), project_name: z.string(), title: z.string(), status: z.enum(runStatuses),
  branch: z.string().nullable(), error: z.string().nullable(), last_error: z.string().nullable(),
  created_at: z.string(), last_progress_at: z.string(), stale: z.boolean(), has_live_job: z.boolean(), can_stop: z.boolean(),
  job_id: z.number().nullable(), job_status: z.enum(["queued", "running", "done", "dead"]).nullable(), attempts: z.number().nullable(),
});
const reviewItem = z.object({
  id: z.string(), revision: z.string(), reviewer_user_id: z.string().uuid(),
  decision: z.enum(["approved", "changes_requested"]), comment: z.string().nullable(), created_at: z.string(),
});
const reviewOut = z.object({ revision: z.string().nullable(), can_review: z.boolean(), decision: reviewItem.nullable(), items: z.array(reviewItem) });

export async function runRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/recovery/runs", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: [TAG], summary: "Team-scoped worker recovery dashboard", security: bearer,
      querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).default(0) }),
      response: { 200: z.object({ items: z.array(recoveryRunOut) }), 403: errorResponse },
    },
  }, async (request) => ({ items: await listRecoveryRuns(currentUser(request), request.query.limit, request.query.offset) }));

  app.get("/runs/:run_id/recovery", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: [TAG], summary: "Persisted job attempt and recovery history", security: bearer, params: runParams,
      response: { 200: z.object({ items: z.array(z.object({
        id: z.number(), job_id: z.number().nullable(), event: z.string(), message: z.string(), created_at: z.string(),
      })) }), 403: errorResponse, 404: errorResponse },
    },
  }, async (request) => ({ items: await recoveryHistory(currentUser(request), request.params.run_id) }));

  app.post("/runs/:run_id/recover", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: [TAG], summary: "Stop an abandoned run without replaying work", security: bearer, params: runParams,
      body: z.object({ approved: z.boolean(), expected_status: z.enum(runStatuses) }),
      response: { 200: z.object({ run_id: z.string().uuid(), status: z.literal("failed") }), 403: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => stopAbandonedRun(currentUser(request), request.params.run_id, request.body));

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
      description: "Any team member. A ticket integration is optional. Superadmins and Solution developers automatically push a ticket-named feature branch when checks and project policy allow. Contributors stop at `prepared` and share the run id for an authorized developer or Superadmin to review and push. Agent-created PRs remain Superadmin-only and require explicit confirmation.",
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

  app.get("/runs/:run_id/diff", {
    preHandler: authenticate,
    schema: {
      tags: [TAG], summary: "Bounded, redacted review snapshot of a run's verified or attempted changes", security: bearer, params: runParams,
      response: { 200: z.object({
        available: z.boolean(),
        diff: z.object({
          truncated: z.boolean(),
          files: z.array(z.object({
            path: z.string(), previous_path: z.string().nullable(), binary: z.boolean(),
            lines: z.array(z.object({
              kind: z.enum(["context", "added", "removed", "hunk"]), old_line: z.number().nullable(), new_line: z.number().nullable(), text: z.string(),
            })),
          })),
        }).nullable(),
      }), 404: errorResponse },
    },
  }, async (request) => getRunDiff(currentUser(request).org_id, request.params.run_id));

  app.get("/runs/:run_id/review", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "Review state and history", security: bearer, params: runParams,
      response: { 200: reviewOut, 403: errorResponse, 404: errorResponse } },
  }, async (request) => getTeamReview(currentUser(request), request.params.run_id));

  app.post("/runs/:run_id/review", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "Record a decision on the exact saved revision", security: bearer, params: runParams,
      body: z.object({ revision: z.string().min(1).max(128), decision: z.enum(["approved", "changes_requested"]), comment: z.string().max(4000).optional() }),
      response: { 200: reviewOut, 403: errorResponse, 404: errorResponse, 409: errorResponse } },
  }, async (request) => submitTeamReview(currentUser(request), request.params.run_id, request.body));

  app.post("/runs/:run_id/retry", {
    preHandler: requireRole(memberRoles),
    schema: {
      tags: [TAG],
      summary: "Retry or revise a run with its original model and requirements",
      description: "Requires explicit approval. A prepared or ready run can be revised only after changes are requested on its current review. Starts a separate branch, never updates an existing PR. Ticket work is re-read. Awaiting-input runs require an answer.",
      security: bearer,
      params: runParams,
      body: z.object({ approved: z.boolean(), instructions: z.string().max(8000).optional() }),
      response: {
        202: z.object({ run_id: z.string().uuid(), source_run_id: z.string().uuid(), project: z.string(), ticket_id: z.string(), ticket_title: z.string(), base_branch: z.string() }),
        400: errorResponse, 402: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse, 412: errorResponse, 429: errorResponse,
      },
    },
  }, async (request, reply) => reply.code(202).send(await retryRun(currentUser(request), request.params.run_id, request.body)));

  app.get("/runs/:run_id/events", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Run timeline",
      security: bearer,
      params: runParams,
      querystring: z.object({ after_id: z.coerce.number().int().min(0).default(0) }),
      response: {
        200: z.object({ items: z.array(z.object({ id: z.number(), run_id: z.string().uuid(), step: z.string(), level: z.string(), message: z.string(), data: z.unknown(), created_at: z.string() })) }),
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
        await authenticate(request);
        if (currentUser(request).org_id !== user.org_id || currentUser(request).id !== user.id) break;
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
          if (events.length) continue;
          reply.raw.write(`event: complete\ndata: ${JSON.stringify({ status })}\n\n`);
          break;
        }
        if (events.length === 500) continue;
      } catch (error) {
        request.log.warn({ err: error, run_id: runId }, "run event stream poll failed");
        break;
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
      summary: "Push a reviewed, prepared fix (by run id)",
      description: "Solution developer or Super admin. Shared teams require approval of the exact saved revision. An optional explicit approval records that revision's review and queues its push in one transaction. Re-applies the saved, checked change to a fresh clone and pushes the feature branch; the AI does not run again.",
      security: bearer,
      params: runParams,
      body: z.object({ approval: z.object({ approved: z.literal(true), revision: z.string().min(1).max(128) }).optional() }).optional(),
      response: { 200: runOut, 403: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => pushPreparedRun(currentUser(request), request.params.run_id, request.body?.approval));

  app.post("/runs/:run_id/pull-request", {
    preHandler: requireRole(pullRequestRoles),
    schema: {
      tags: [TAG],
      summary: "Raise the pull request into the base branch (one click, after testing)",
      description: "Super admin only. Optional explicit approval records the exact published revision's review in the same transaction as PR creation; current role, project, revision and remote-head checks apply.",
      security: bearer,
      params: runParams,
      body: z.object({ approval: z.object({ approved: z.literal(true), revision: z.string().min(1).max(128), branch: z.string().min(1) }).optional() }).optional(),
      response: { 200: z.object({ pr_url: z.string(), pr_number: z.number().nullable(), already_raised: z.boolean() }), 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => raisePullRequest(currentUser(request), request.params.run_id, request.body?.approval));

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
