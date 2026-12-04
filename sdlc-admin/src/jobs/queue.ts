import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { conflict } from "../errors.js";
import { currentRequestId, traceContext } from "../observability/context.js";
import { jobsProcessed } from "../observability/metrics.js";
import { withSpan } from "../observability/tracing.js";
import { runMaintenance } from "../maintenance/retention.js";
import { recoverStuckRuns } from "./recovery.js";
import { randomUUID } from "node:crypto";
import { context } from "@opentelemetry/api";
import { currentTraceParent, restoredTraceParent } from "../observability/tracing.js";
import { failureDetails } from "../observability/failures.js";
import { safeLogText } from "../observability/redact.js";

export interface Logger {
  info: (object: object, message?: string) => void;
  warn: (object: object, message?: string) => void;
  error: (object: object, message?: string) => void;
  child?: (bindings: Record<string, unknown>) => Logger;
}

export interface JobContext {
  job_id: number;
  attempt: number;
  lease_token: string;
  assertLease: () => Promise<void>;
  /** Request that enqueued the job, when there was one. */
  request_id?: string;
  log?: Logger;
}

interface JobHandler {
  run: (payload: Record<string, unknown>, context: JobContext) => Promise<void>;
  /** Called when a job is given up on (dead-lettered after its last attempt, or its worker disappeared). */
  onAbandoned?: (payload: Record<string, unknown>, error: string) => Promise<void>;
}

export type JobStatus = "queued" | "running" | "done" | "dead";

interface ClaimedJob {
  id: number;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  request_id: string | null;
  lease_token: string;
  trace_parent: string | null;
}

export class JobLeaseLost extends Error {
  constructor() {
    super("The worker no longer owns this job lease");
    this.name = "JobLeaseLost";
  }
}

const handlers = new Map<string, JobHandler>();
const HEARTBEAT_MS = 30_000;
const RECOVERY_INTERVAL_MS = 60_000;

export const childLogger = (log: Logger, bindings: Record<string, unknown>): Logger => (log.child ? log.child(bindings) : log);

export function registerJobHandler(kind: string, handler: JobHandler): void {
  handlers.set(kind, handler);
}

export function jobHandler(kind: string): JobHandler | undefined {
  return handlers.get(kind);
}

/** Delay before the next attempt: base * 2^(attempt-1) seconds, capped. */
export function backoffSeconds(
  attempt: number,
  base = settings.JOB_BACKOFF_BASE_SECONDS,
  max = settings.JOB_BACKOFF_MAX_SECONDS,
): number {
  return Math.min(max, base * 2 ** Math.max(0, attempt - 1));
}

export async function enqueueJob(
  kind: string,
  payload: Record<string, unknown>,
  options: { maxAttempts?: number; delaySeconds?: number } = {},
  db: Queryable = pool,
): Promise<number> {
  const result = await db.query<{ id: string }>(
    `WITH created AS (
       INSERT INTO jobs (kind, payload, max_attempts, run_after, request_id, trace_parent)
       VALUES ($1, $2, $3, now() + make_interval(secs => $4), $5, $6) RETURNING id
     ), logged AS (
       INSERT INTO job_events (job_id, event, message) SELECT id, 'queued', 'Job queued' FROM created
     ) SELECT id FROM created`,
    [kind, JSON.stringify(payload), options.maxAttempts ?? settings.JOB_MAX_ATTEMPTS, options.delaySeconds ?? 0, currentRequestId() ?? null, currentTraceParent()],
  );
  return Number(result.rows[0].id);
}

/** Claims the oldest ready job of a kind this process can run. */
async function claim(kinds: string[], jobId?: number): Promise<ClaimedJob | null> {
  if (!kinds.length) return null;
  const result = await pool.query<Omit<ClaimedJob, "id"> & { id: string }>(
    `WITH claimed AS (UPDATE jobs SET status = 'running', locked_at = now(), lease_token = gen_random_uuid(), attempts = attempts + 1
     WHERE id = (
       SELECT id FROM jobs WHERE status = 'queued' AND run_after <= now() AND kind = ANY($1) AND ($2::bigint IS NULL OR id = $2)
       ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1
     )
     RETURNING id, kind, payload, attempts, max_attempts, request_id, lease_token, trace_parent),
     logged AS (INSERT INTO job_events (job_id, event, message)
       SELECT id, 'claimed', 'Worker claimed attempt ' || attempts FROM claimed)
     SELECT * FROM claimed`,
    [kinds, jobId ?? null],
  );
  const row = result.rows[0];
  return row ? { ...row, id: Number(row.id) } : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Jobs that carry a run_id (fix runs) also renew that run's lease, see recoverStuckRuns.
const runIdOf = (payload: Record<string, unknown>) => (typeof payload.run_id === "string" && UUID.test(payload.run_id) ? payload.run_id : null);

async function heartbeat(job: ClaimedJob): Promise<void> {
  const renewed = await pool.query(
    `UPDATE jobs SET locked_at = now() WHERE id = $1 AND status = 'running' AND lease_token = $2
     AND locked_at > now() - make_interval(secs => $3)`,
    [job.id, job.lease_token, settings.WORKER_LEASE_SECONDS],
  );
  if (!renewed.rowCount) throw new JobLeaseLost();
  const runId = runIdOf(job.payload);
  if (runId) await pool.query(
    `UPDATE agent_runs SET heartbeat_at = now() WHERE id = $1 AND EXISTS
     (SELECT 1 FROM jobs WHERE id = $2 AND status = 'running' AND lease_token = $3)`,
    [runId, job.id, job.lease_token],
  );
}

async function assertJobLease(job: ClaimedJob): Promise<void> {
  const result = await pool.query(
    `SELECT 1 FROM jobs WHERE id = $1 AND status = 'running' AND lease_token = $2
     AND locked_at > now() - make_interval(secs => $3)`,
    [job.id, job.lease_token, settings.WORKER_LEASE_SECONDS],
  );
  if (!result.rowCount) throw new JobLeaseLost();
}

async function execute(job: ClaimedJob, log: Logger): Promise<void> {
  const handler = handlers.get(job.kind);
  const runId = runIdOf(job.payload);
  const requestId = job.request_id ?? randomUUID();
  const jobLog = childLogger(log, { job_id: job.id, kind: job.kind, attempt: job.attempts, request_id: requestId, ...(runId ? { run_id: runId } : {}) });
  const started = Date.now();
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    await heartbeat(job);
    timer = setInterval(() => {
      void heartbeat(job).catch((error: unknown) => jobLog.warn({ err: error }, "job heartbeat failed"));
    }, Math.min(HEARTBEAT_MS, settings.WORKER_LEASE_SECONDS * 1000 / 3));
    if (!handler) throw new Error(`no handler for job kind ${job.kind}`);
    jobLog.info({ event: "job.started" }, "Worker started a job attempt");
    await traceContext.run({ request_id: requestId, job_id: job.id, run_id: runId ?? undefined, log: jobLog }, () =>
      context.with(restoredTraceParent(job.trace_parent), () =>
      withSpan(`job ${job.kind}`, { "job.id": job.id, "job.attempt": job.attempts, "request.id": job.request_id ?? undefined }, () =>
        handler.run(job.payload, { job_id: job.id, attempt: job.attempts, lease_token: job.lease_token, assertLease: () => assertJobLease(job), request_id: requestId, log: jobLog }))));
    const finished = await pool.query(
      `WITH finished AS (UPDATE jobs SET status = 'done', locked_at = NULL, lease_token = NULL, finished_at = now()
       WHERE id = $1 AND status = 'running' AND lease_token = $2 AND locked_at > now() - make_interval(secs => $3) RETURNING id),
       logged AS (INSERT INTO job_events (job_id, event, message) SELECT id, 'done', 'Worker completed the job' FROM finished)
       SELECT id FROM finished`,
      [job.id, job.lease_token, settings.WORKER_LEASE_SECONDS],
    );
    if (!finished.rowCount) throw new JobLeaseLost();
    jobsProcessed.inc({ kind: job.kind, outcome: "done" });
    jobLog.info({ event: "job.finished", outcome: "done", duration_ms: Date.now() - started }, "Worker finished the job; check the run outcome separately");
  } catch (error) {
    if (error instanceof JobLeaseLost) {
      jobLog.warn({ event: "job.lease_lost", error_code: "JOB_LEASE_LOST", action: "Check worker restarts and lease/heartbeat settings.", err: error }, "Job result ignored after lease loss");
      return;
    }
    const message = safeLogText(error instanceof Error ? error.message : String(error), 4000);
    const retry = job.attempts < job.max_attempts;
    const delay = backoffSeconds(job.attempts);
    const failed = await pool.query(
      `WITH failed AS (UPDATE jobs SET status = $2::varchar, last_error = $3, locked_at = NULL, lease_token = NULL,
         run_after = CASE WHEN $2::varchar = 'queued' THEN now() + make_interval(secs => $4) ELSE run_after END,
         finished_at = CASE WHEN $2::varchar = 'dead' THEN now() END
       WHERE id = $1 AND status = 'running' AND lease_token = $5 AND locked_at > now() - make_interval(secs => $6) RETURNING id),
       logged AS (INSERT INTO job_events (job_id, event, message)
         SELECT id, CASE WHEN $2::varchar = 'queued' THEN 'retry_scheduled' ELSE 'dead' END, $3 FROM failed)
       SELECT id FROM failed`,
      [job.id, retry ? "queued" : "dead", message.slice(0, 4000), delay, job.lease_token, settings.WORKER_LEASE_SECONDS],
    );
    if (!failed.rowCount) {
      jobLog.warn({ err: error }, "job failure ignored after lease loss");
      return;
    }
    jobsProcessed.inc({ kind: job.kind, outcome: retry ? "retry" : "dead" });
    if (retry) jobLog.warn({ event: "job.retry_scheduled", err: error, ...failureDetails(error), retry_in_seconds: delay, duration_ms: Date.now() - started }, "Job failed; retry scheduled");
    else {
      jobLog.error({ event: "job.dead_lettered", err: error, ...failureDetails(error), attempts: job.attempts, duration_ms: Date.now() - started }, "Job failed on its last attempt; moved to dead letters");
      await handler?.onAbandoned?.(job.payload, message).catch((abandonError: unknown) => jobLog.error({ err: abandonError }, "job abandon hook failed"));
    }
  } finally {
    if (timer) clearInterval(timer);
  }
}

/** Requeues (or dead-letters) jobs whose worker stopped sending heartbeats. */
export async function recoverStaleJobs(log: Logger, leaseSeconds = settings.WORKER_LEASE_SECONDS): Promise<number> {
  const result = await pool.query<{
    id: string;
    kind: string;
    payload: Record<string, unknown>;
    status: JobStatus;
    request_id: string | null;
    trace_parent: string | null;
  }>(
    `WITH recovered AS (UPDATE jobs SET status = CASE WHEN attempts < max_attempts AND NOT (
         kind = 'fix_run' AND EXISTS (
           SELECT 1 FROM agent_runs r
           WHERE r.id::text = jobs.payload->>'run_id' AND r.status <> 'queued'
         )
       ) THEN 'queued' ELSE 'dead' END,
       finished_at = CASE WHEN attempts < max_attempts AND NOT (
         kind = 'fix_run' AND EXISTS (
           SELECT 1 FROM agent_runs r
           WHERE r.id::text = jobs.payload->>'run_id' AND r.status <> 'queued'
         )
       ) THEN NULL ELSE now() END,
       last_error = 'worker stopped while running the job', locked_at = NULL, lease_token = NULL, run_after = now()
     WHERE status = 'running' AND locked_at < now() - make_interval(secs => $1)
     RETURNING id, kind, payload, status, request_id, trace_parent),
     logged AS (INSERT INTO job_events (job_id, event, message)
       SELECT id, 'lease_expired', 'Worker lease expired; job moved to ' || status FROM recovered),
     dispatches AS (INSERT INTO jobs (kind, payload, max_attempts, run_after, request_id, trace_parent)
       SELECT 'github_actions_dispatch', jsonb_build_object('job_id', id), $3, now(), request_id, trace_parent
       FROM recovered WHERE $2::boolean AND kind = 'fix_run' AND status = 'queued'
       RETURNING id),
     dispatch_logged AS (INSERT INTO job_events (job_id, event, message)
       SELECT id, 'queued', 'GitHub Actions worker redispatch queued after lease expiry' FROM dispatches)
     SELECT * FROM recovered`,
    [leaseSeconds, settings.GITHUB_ACTIONS_WORKER_ENABLED, settings.JOB_MAX_ATTEMPTS],
  );
  for (const row of result.rows) {
    log.warn({ job_id: Number(row.id), kind: row.kind, status: row.status }, "recovered a job abandoned by a stopped worker");
    if (row.status === "dead") {
      jobsProcessed.inc({ kind: row.kind, outcome: "dead" });
      const message = row.kind === "fix_run"
        ? "The worker stopped reporting progress. Check the repository for a branch before retrying; changes may already have been pushed."
        : "The worker stopped while this was running";
      await handlers.get(row.kind)?.onAbandoned?.(row.payload, message).catch(
        (error: unknown) => log.error({ err: error, job_id: Number(row.id) }, "job abandon hook failed"),
      );
    }
  }
  return result.rows.length + await recoverUnclaimedGitHubJobs(log);
}

async function recoverUnclaimedGitHubJobs(log: Logger): Promise<number> {
  if (!settings.GITHUB_ACTIONS_WORKER_ENABLED) return 0;
  const retryWindowSeconds = Math.max(
    settings.GITHUB_ACTIONS_WORKER_START_TIMEOUT_SECONDS,
    settings.JOB_BACKOFF_MAX_SECONDS + settings.WORKER_LEASE_SECONDS,
  );
  const message = "GitHub Actions accepted the worker dispatch, but no runner claimed the fix job. Check Actions availability, billing limits, and workflow configuration before retrying.";
  const result = await pool.query<{ id: string; payload: Record<string, unknown> }>(
    `WITH latest_dispatches AS (
       SELECT DISTINCT ON (payload->>'job_id')
         payload->>'job_id' AS job_id, finished_at AS dispatched_at, created_at AS requested_at
       FROM jobs WHERE kind = 'github_actions_dispatch' AND status = 'done' AND finished_at IS NOT NULL
       ORDER BY payload->>'job_id', finished_at DESC
     ), expired AS (
       UPDATE jobs j SET status = 'dead', finished_at = now(), last_error = $3, locked_at = NULL, lease_token = NULL
       FROM latest_dispatches d
       WHERE j.id::text = d.job_id AND j.kind = 'fix_run' AND j.status = 'queued'
         AND d.dispatched_at < now() - make_interval(secs => $1)
         AND NOT EXISTS (
           SELECT 1 FROM jobs pending
           WHERE pending.kind = 'github_actions_dispatch'
             AND pending.payload->>'job_id' = j.id::text AND pending.status IN ('queued', 'running')
         )
         AND (
           (NOT EXISTS (
             SELECT 1 FROM job_events e WHERE e.job_id = j.id
               AND e.event IN ('claimed', 'retry_scheduled') AND e.created_at > d.requested_at
           ))
           OR NOT EXISTS (
             SELECT 1 FROM job_events e WHERE e.job_id = j.id
               AND e.event IN ('claimed', 'retry_scheduled') AND e.created_at > d.requested_at
               AND e.created_at >= now() - make_interval(secs => $2)
           )
         )
       RETURNING j.id, j.payload
     ), logged AS (
       INSERT INTO job_events (job_id, event, message)
       SELECT id, 'worker_start_timeout', $3 FROM expired
     )
     SELECT * FROM expired`,
    [settings.GITHUB_ACTIONS_WORKER_START_TIMEOUT_SECONDS, retryWindowSeconds, message],
  );
  for (const row of result.rows) {
    log.error({ event: "worker.start_timeout", job_id: Number(row.id) }, message);
    jobsProcessed.inc({ kind: "fix_run", outcome: "dead" });
    await handlers.get("fix_run")?.onAbandoned?.(row.payload, message).catch(
      (error: unknown) => log.error({ err: error, job_id: Number(row.id) }, "job abandon hook failed"),
    );
  }
  return result.rows.length;
}

/** Claims and runs one ready job (of the given kinds, default every registered kind); returns its id. */
export async function processNextJob(log: Logger, kinds = [...handlers.keys()]): Promise<number | null> {
  const job = await claim(kinds);
  if (!job) return null;
  await execute(job, log);
  return job.id;
}

/** Claims one specific job and waits through its queue retries until it reaches a terminal state. */
export async function processJobById(id: number, log: Logger, kind = "fix_run"): Promise<void> {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("job id must be a positive safe integer");
  if (!handlers.has(kind)) throw new Error(`no handler for job kind ${kind}`);
  while (true) {
    const result = await pool.query<{ kind: string; status: JobStatus; run_after: Date; last_error: string | null }>(
      "SELECT kind, status, run_after, last_error FROM jobs WHERE id = $1",
      [id],
    );
    const row = result.rows[0];
    if (!row) throw new Error(`job ${id} was not found`);
    if (row.kind !== kind) throw new Error(`job ${id} has kind ${row.kind}, expected ${kind}`);
    if (row.status === "done") return;
    if (row.status === "dead") throw new Error(`job ${id} failed permanently: ${safeLogText(row.last_error ?? "no error details")}`);

    const delayMs = row.status === "running" ? 2000 : Math.max(0, row.run_after.getTime() - Date.now());
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, 5000)));
      continue;
    }

    const job = await claim([kind], id);
    if (job) await execute(job, log);
    else await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

export interface JobRow {
  id: number;
  kind: string;
  status: JobStatus;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  request_id: string | null;
  run_after: string;
  created_at: string;
  finished_at: string | null;
}

export async function listJobs(status: JobStatus, limit = 100): Promise<JobRow[]> {
  const result = await pool.query<Omit<JobRow, "id" | "run_after" | "created_at" | "finished_at"> & {
    id: string; run_after: Date; created_at: Date; finished_at: Date | null;
  }>(
    `SELECT id, kind, status, payload, attempts, max_attempts, last_error, request_id, run_after, created_at, finished_at
     FROM jobs WHERE status = $1 ORDER BY id DESC LIMIT $2`,
    [status, limit],
  );
  return result.rows.map((row) => ({
    ...row,
    id: Number(row.id),
    run_after: row.run_after.toISOString(),
    created_at: row.created_at.toISOString(),
    finished_at: row.finished_at?.toISOString() ?? null,
  }));
}

/** Puts a dead-lettered job back on the queue with a fresh set of attempts. */
export async function retryDeadJob(id: number): Promise<boolean> {
  return inTransaction(async (client) => {
    const job = await client.query<{ kind: string }>("SELECT kind FROM jobs WHERE id = $1 AND status = 'dead' FOR UPDATE", [id]);
    if (!job.rows[0]) return false;
    if (job.rows[0].kind === "fix_run") throw conflict("Fix jobs cannot be replayed. Reconcile the original run, then explicitly retry it as a new run.");
    await client.query("UPDATE jobs SET status = 'queued', attempts = 0, run_after = now(), finished_at = NULL WHERE id = $1", [id]);
    await client.query("INSERT INTO job_events (job_id, event, message) VALUES ($1, 'operator_retry', 'Dead job requeued by an operator')", [id]);
    return true;
  });
}

export interface WorkerOptions {
  concurrency?: number;
  /** Periodic recovery of abandoned jobs and runs (default: recoverStaleJobs + recoverStuckRuns). */
  recover?: (log: Logger) => Promise<void>;
  /** Periodic housekeeping (default: data retention every MAINTENANCE_INTERVAL_MINUTES). */
  maintenance?: { run: (log: Logger) => Promise<unknown>; intervalMs: number };
}

/** Polls the jobs table and runs up to `concurrency` jobs at a time; also recovers abandoned work and runs maintenance. */
export function startWorker(log: Logger, options: WorkerOptions = {}): { stop: () => Promise<void> } {
  const concurrency = options.concurrency ?? settings.WORKER_CONCURRENCY;
  const kinds = [...handlers.keys()].filter((kind) => !settings.GITHUB_ACTIONS_WORKER_ENABLED || kind !== "fix_run");
  let stopping = false;
  const running = new Set<Promise<void>>();
  let lastRecovery = 0;
  let lastMaintenance = 0;
  let maintenance: Promise<unknown> | null = null;
  const recover = options.recover ?? (async (logger: Logger) => {
    await recoverStaleJobs(logger);
    await recoverStuckRuns(logger);
  });
  const housekeeping = options.maintenance ?? { run: runMaintenance, intervalMs: settings.MAINTENANCE_INTERVAL_MINUTES * 60_000 };

  const loop = async () => {
    while (!stopping) {
      try {
        if (Date.now() - lastRecovery > RECOVERY_INTERVAL_MS) {
          lastRecovery = Date.now();
          await recover(log);
        }
        if (!maintenance && Date.now() - lastMaintenance > housekeeping.intervalMs) {
          lastMaintenance = Date.now();
          maintenance = housekeeping.run(log)
            .catch((error: unknown) => log.error({ event: "maintenance.retention_sweep.failed", durationMs: Date.now() - lastMaintenance, err: error, ...failureDetails(error) }, "Retention sweep failed"))
            .finally(() => {
              maintenance = null;
            });
        }
        if (running.size < concurrency) {
          const job = await claim(kinds);
          if (job) {
            const task = execute(job, log).finally(() => running.delete(task));
            running.add(task);
            continue;
          }
        }
      } catch (error) {
        log.error({ err: error }, "job worker poll failed");
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  };
  const main = loop();
  log.info({ event: "worker.started", concurrency, kinds }, "Job worker started");
  return {
    stop: async () => {
      stopping = true;
      await main;
      await Promise.allSettled([...running, maintenance]);
    },
  };
}
