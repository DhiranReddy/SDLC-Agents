import { settings } from "../config.js";
import { pool, type Queryable } from "../db.js";

export interface JobContext {
  job_id: number;
  attempt: number;
}

interface JobHandler {
  run: (payload: Record<string, unknown>, context: JobContext) => Promise<void>;
  /** Called when a job is given up on (failed for good, or its worker disappeared). */
  onAbandoned?: (payload: Record<string, unknown>, error: string) => Promise<void>;
}

const handlers = new Map<string, JobHandler>();
const HEARTBEAT_MS = 30_000;
const STALE_AFTER = "3 minutes";

export function registerJobHandler(kind: string, handler: JobHandler): void {
  handlers.set(kind, handler);
}

export async function enqueueJob(
  kind: string,
  payload: Record<string, unknown>,
  options: { maxAttempts?: number; delaySeconds?: number } = {},
  db: Queryable = pool,
): Promise<number> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO jobs (kind, payload, max_attempts, run_after)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4)) RETURNING id`,
    [kind, JSON.stringify(payload), options.maxAttempts ?? 1, options.delaySeconds ?? 0],
  );
  return Number(result.rows[0].id);
}

async function claim(): Promise<{ id: number; kind: string; payload: Record<string, unknown>; attempts: number; max_attempts: number } | null> {
  const result = await pool.query<{ id: string; kind: string; payload: Record<string, unknown>; attempts: number; max_attempts: number }>(
    `UPDATE jobs SET status = 'running', locked_at = now(), attempts = attempts + 1
     WHERE id = (
       SELECT id FROM jobs WHERE status = 'queued' AND run_after <= now()
       ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1
     )
     RETURNING id, kind, payload, attempts, max_attempts`,
  );
  const row = result.rows[0];
  return row ? { ...row, id: Number(row.id) } : null;
}

async function recoverStale(log: Logger): Promise<void> {
  const result = await pool.query<{ kind: string; payload: Record<string, unknown>; status: string }>(
    `UPDATE jobs SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
       last_error = 'worker stopped while running the job', locked_at = NULL
     WHERE status = 'running' AND locked_at < now() - interval '${STALE_AFTER}'
     RETURNING kind, payload, status`,
  );
  for (const row of result.rows) {
    log.warn({ kind: row.kind }, "recovered a job abandoned by a stopped worker");
    if (row.status === "failed") await handlers.get(row.kind)?.onAbandoned?.(row.payload, "The worker stopped while this was running").catch(() => undefined);
  }
}

interface Logger {
  info: (object: object, message?: string) => void;
  warn: (object: object, message?: string) => void;
  error: (object: object, message?: string) => void;
}

async function execute(job: NonNullable<Awaited<ReturnType<typeof claim>>>, log: Logger): Promise<void> {
  const handler = handlers.get(job.kind);
  const heartbeat = setInterval(() => {
    void pool.query("UPDATE jobs SET locked_at = now() WHERE id = $1", [job.id]).catch(() => undefined);
  }, HEARTBEAT_MS);
  try {
    if (!handler) throw new Error(`no handler for job kind ${job.kind}`);
    await handler.run(job.payload, { job_id: job.id, attempt: job.attempts });
    await pool.query("UPDATE jobs SET status = 'done', locked_at = NULL WHERE id = $1", [job.id]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const retry = job.attempts < job.max_attempts;
    log.error({ err: error, job_id: job.id, kind: job.kind, retry }, "job failed");
    await pool.query(
      `UPDATE jobs SET status = $2, last_error = $3, locked_at = NULL,
         run_after = now() + make_interval(secs => $4) WHERE id = $1`,
      [job.id, retry ? "queued" : "failed", message.slice(0, 4000), 30 * 2 ** (job.attempts - 1)],
    );
    if (!retry) await handler?.onAbandoned?.(job.payload, message).catch(() => undefined);
  } finally {
    clearInterval(heartbeat);
  }
}

/** Polls the jobs table and runs up to WORKER_CONCURRENCY jobs at a time. */
export function startWorker(log: Logger, concurrency = settings.WORKER_CONCURRENCY): { stop: () => Promise<void> } {
  let stopping = false;
  const running = new Set<Promise<void>>();
  let lastRecovery = 0;

  const loop = async () => {
    while (!stopping) {
      try {
        if (Date.now() - lastRecovery > 60_000) {
          lastRecovery = Date.now();
          await recoverStale(log);
        }
        if (running.size < concurrency) {
          const job = await claim();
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
  log.info({ concurrency }, "job worker started");
  return {
    stop: async () => {
      stopping = true;
      await main;
      await Promise.allSettled(running);
    },
  };
}
