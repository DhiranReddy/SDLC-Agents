import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { settings, type Settings } from "../config.js";
import { pool } from "../db.js";
import { listJobs, retryDeadJob } from "../jobs/queue.js";
import { activeRuns, jobQueueDepth, PROMETHEUS_CONTENT_TYPE, registry } from "./metrics.js";

/**
 * Operator endpoints (/metrics, /ops/*): with METRICS_TOKEN set they need `Authorization: Bearer <token>`;
 * without it they are open outside production and hidden in production.
 */
export function operatorAccess(
  authorization: string | undefined,
  config: Pick<Settings, "METRICS_TOKEN" | "ENVIRONMENT"> = settings,
): "ok" | "unauthorized" | "disabled" {
  if (!config.METRICS_TOKEN) return config.ENVIRONMENT === "production" ? "disabled" : "ok";
  const presented = Buffer.from(/^Bearer\s+(.+)$/i.exec(authorization ?? "")?.[1]?.trim() ?? "");
  const expected = Buffer.from(config.METRICS_TOKEN);
  return presented.length === expected.length && timingSafeEqual(presented, expected) ? "ok" : "unauthorized";
}

async function guard(authorization: string | undefined, reply: FastifyReply): Promise<FastifyReply | undefined> {
  const access = operatorAccess(authorization);
  if (access === "disabled") return reply.code(404).send({ detail: "Not found" });
  if (access === "unauthorized") return reply.code(401).header("WWW-Authenticate", "Bearer").send({ detail: "Invalid metrics token" });
  return undefined;
}

let databaseGauges = false;

/** Queue depth and active runs are read from the database at scrape time, so they cover every worker. */
export function registerDatabaseGauges(): void {
  if (databaseGauges) return;
  databaseGauges = true;
  registry.onCollect(async () => {
    const jobs = await pool.query<{ status: string; count: string }>(
      "SELECT status, count(*)::text AS count FROM jobs WHERE status IN ('queued', 'running', 'dead') GROUP BY status",
    );
    for (const status of ["queued", "running", "dead"]) {
      jobQueueDepth.set({ status }, Number(jobs.rows.find((row) => row.status === status)?.count ?? 0));
    }
    const runs = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM agent_runs WHERE status IN ('queued', 'cloning', 'preparing', 'fixing', 'verifying', 'pushing')",
    );
    activeRuns.set({}, Number(runs.rows[0].count));
  });
}

export async function operatorRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  registerDatabaseGauges();
  app.get("/metrics", { onRequest: async (request, reply) => guard(request.headers.authorization, reply), schema: { hide: true } }, async (_request, reply) => {
    return reply.type(PROMETHEUS_CONTENT_TYPE).send(await registry.render());
  });

  app.get("/ops/jobs", {
    onRequest: async (request, reply) => guard(request.headers.authorization, reply),
    schema: {
      hide: true,
      querystring: z.object({
        status: z.enum(["queued", "running", "done", "dead"]).default("dead"),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      }),
    },
  }, async (request) => {
    return { jobs: await listJobs(request.query.status, request.query.limit) };
  });

  app.post("/ops/jobs/:job_id/retry", {
    onRequest: async (request, reply) => guard(request.headers.authorization, reply),
    schema: { hide: true, params: z.object({ job_id: z.coerce.number().int().positive() }) },
  }, async (request, reply) => {
    const jobId = request.params.job_id;
    if (!(await retryDeadJob(jobId))) return reply.code(404).send({ detail: "No dead-lettered job with that id" });
    request.log.info({ job_id: jobId }, "dead-lettered job requeued by an operator");
    return { job_id: jobId, status: "queued" };
  });
}
