import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles, memberRoles, pushRoles } from "../models.js";
import { analyticsQuery, deliveryAnalytics } from "../lifecycle/analytics.js";
import { bundleInput, draftBundle, listBundles, publishBundle } from "../lifecycle/bundles.js";
import { refreshReadiness, savedReadiness } from "../lifecycle/readiness.js";
import { bearer, errorResponse } from "./auth.js";

const projectParams = z.object({ project_id: z.string().uuid() });
const runParams = z.object({ run_id: z.string().uuid() });
const quality = z.object({ status: z.enum(["passed", "failed", "not_configured"]), reasons: z.array(z.string()) });
const readiness = z.object({
  run_id: z.string().uuid(), head_sha: z.string(), checked_at: z.string(),
  status: z.enum(["ready", "blocked", "unknown"]), merged: z.boolean(), reasons: z.array(z.string()),
  checks: z.array(z.object({ name: z.string(), state: z.string() })), approvals: z.number(), required_approvals: z.number(), quality,
});
const source = z.object({
  run_id: z.string().uuid(), commit_sha: z.string(), pr_number: z.number(), ticket_id: z.string(), title: z.string(), summary: z.string(),
  requirements: z.array(z.object({ criterion: z.string(), status: z.string(), tests: z.array(z.string()), test_check: z.string() })),
  checks: z.array(z.object({ name: z.string(), status: z.string() })),
});
const bundle = z.object({
  id: z.string().uuid(), version: z.string(), environment: z.string(), status: z.enum(["draft", "published"]),
  content: z.object({ source_runs: z.array(source), deployment_checks: z.array(z.string()), rollback_instructions: z.string(), notice: z.string() }),
  content_hash: z.string(), source_hash: z.string(), created_at: z.string(), published_at: z.string().nullable(), markdown: z.string(),
});
const count = z.number().int().nonnegative();
const metric = z.number().nullable();
const analytics = z.object({
  days: count, environment: z.string(), since: z.string(), until: z.string(), runs: count, merged_runs: count,
  merge_rate: metric, request_to_observed_merge_seconds: metric, lead_time_samples: count,
  successful_deployments: count, failed_deployments: count, deployment_frequency_per_day: z.number(), workflow_failure_rate: metric,
  unclassified_deployments: count, rollbacks: count, reported_recovery_seconds: metric, recovery_samples: count,
  unresolved_reported_incidents: count, estimated_run_cost_usd: metric, priced_cost_usd: z.number(), unpriced_runs: count,
  spend_per_merged_fix_usd: metric, legacy_deliveries_without_completion_time: count, methodology: z.array(z.string()),
  by_model: z.array(z.object({ model: z.string(), runs: count, merged: count, failed: count, input_tokens: count, output_tokens: count, estimated_cost_usd: metric })),
});
const errors = { 400: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse, 412: errorResponse, 422: errorResponse, 502: errorResponse };

export async function productionRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.get("/runs/:run_id/readiness", {
    preHandler: authenticate, schema: { tags: ["Production feedback"], security: bearer, params: runParams,
      summary: "Read a historical PR readiness snapshot; refresh is always required before a decision",
      response: { 200: z.object({ snapshot: readiness.nullable(), requires_refresh: z.literal(true) }), ...errors } },
  }, (request) => savedReadiness(currentUser(request), request.params.run_id));
  app.post("/runs/:run_id/readiness/refresh", {
    preHandler: requireRole(memberRoles), schema: { tags: ["Production feedback"], security: bearer, params: runParams, body: z.object({}),
      summary: "Read GitHub CI, reviews and branch rules for the exact current PR head",
      response: { 200: readiness, ...errors } },
  }, (request) => refreshReadiness(currentUser(request), request.params.run_id));
  app.get("/projects/:project_id/release-bundles", {
    preHandler: authenticate, schema: { tags: ["Production feedback"], security: bearer, params: projectParams,
      summary: "List internal release bundles, including draft notes and evidence",
      response: { 200: z.object({ items: z.array(bundle) }), ...errors } },
  }, async (request) => ({ items: await listBundles(currentUser(request), request.params.project_id) }));
  app.post("/projects/:project_id/release-bundles", {
    preHandler: requireRole(pushRoles), schema: { tags: ["Production feedback"], security: bearer, params: projectParams, body: bundleInput,
      summary: "Draft release notes from selected merged runs and operator-supplied deployment/rollback instructions",
      response: { 201: bundle, ...errors } },
  }, async (request, reply) => reply.code(201).send(await draftBundle(currentUser(request), request.params.project_id, request.body)));
  app.post("/projects/:project_id/release-bundles/:bundle_id/publish", {
    preHandler: requireRole(adminRoles), schema: { tags: ["Production feedback"], security: bearer,
      params: projectParams.extend({ bundle_id: z.string().uuid() }),
      body: z.object({ approved: z.literal(true), checks_confirmed: z.literal(true), content_hash: z.string().regex(/^[0-9a-f]{64}$/) }),
      summary: "Publish an immutable internal bundle after fresh CI/quality and source checks; does not deploy or create a GitHub release",
      response: { 200: bundle, ...errors } },
  }, (request) => publishBundle(currentUser(request), request.params.project_id, request.params.bundle_id, request.body));
  app.get("/projects/:project_id/delivery-analytics", {
    preHandler: requireRole(adminRoles), schema: { tags: ["Production feedback"], security: bearer, params: projectParams, querystring: analyticsQuery,
      summary: "Read scoped delivery, recovery and model-cost metrics with explicit data provenance",
      response: { 200: analytics, ...errors } },
  }, (request) => deliveryAnalytics(currentUser(request), request.params.project_id, request.query));
}
