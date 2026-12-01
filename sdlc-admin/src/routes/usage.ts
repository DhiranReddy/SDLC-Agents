import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { budgetBody, setBudget, usageSummary } from "../usage/service.js";
import { bearer, errorResponse } from "./auth.js";

const TAG = "Usage";
const tally = {
  requests: z.number(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  total_tokens: z.number(),
  cost: z.number().nullable(),
};
const breakdown = z.object({ key: z.string().nullable(), label: z.string(), ...tally });

/** AI usage and budgets. */
export async function usageRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/usage/summary", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Token usage for the last N days",
      description: "org_admin sees the whole workspace; everyone else sees their own usage. cost is an estimate in USD from the USAGE_PRICES "
        + "environment variable (null when no prices are configured). The budget's month-to-date figure is workspace-wide.",
      security: bearer,
      querystring: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
      response: {
        200: z.object({
          days: z.number(),
          since: z.string(),
          scope: z.enum(["org", "self"]),
          totals: z.object({
            ...tally,
            chat_tokens: z.number(),
            run_tokens: z.number(),
            chat_replies: z.number(),
            runs: z.number(),
            cost_partial: z.boolean(),
          }),
          by_model: z.array(breakdown.extend({ source: z.enum(["chat", "run"]) })),
          by_project: z.array(breakdown),
          by_user: z.array(breakdown),
          daily: z.array(z.object({
            date: z.string(),
            input_tokens: z.number(),
            output_tokens: z.number(),
            chat_tokens: z.number(),
            run_tokens: z.number(),
            total_tokens: z.number(),
          })),
          runs_by_status: z.array(z.object({ status: z.string(), count: z.number() })),
          budget: z.object({
            monthly_token_budget: z.number().nullable(),
            month_to_date_tokens: z.number(),
            percent_used: z.number().nullable(),
            month_start: z.string(),
          }),
          prices_configured: z.boolean(),
        }),
      },
    },
  }, async (request) => usageSummary(currentUser(request), request.query.days));

  app.put("/usage/budget", {
    preHandler: requireRole(["super_admin"]),
    schema: {
      tags: [TAG],
      summary: "Set the workspace's monthly token budget",
      description: "null removes the budget.",
      security: bearer,
      body: budgetBody,
      response: { 200: z.object({ monthly_token_budget: z.number().nullable() }), 422: errorResponse },
    },
  }, async (request) => setBudget(currentUser(request), request.body.monthly_token_budget));
}
