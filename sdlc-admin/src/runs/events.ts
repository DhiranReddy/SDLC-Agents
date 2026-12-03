import { pool, type Queryable } from "../db.js";
import { settings } from "../config.js";
import type { JobContext } from "../jobs/queue.js";
import { observeRunStatus } from "../observability/runs.js";
import { currentLogger } from "../observability/logger.js";

export type RunStatus =
  | "queued" | "cloning" | "preparing" | "fixing" | "verifying" | "pushing" | "needs_input" | "prepared"
  | "ready_for_test" | "failed" | "cancelled" | "pr_raised" | "merged" | "closed";

export const activeStatuses: RunStatus[] = ["queued", "cloning", "preparing", "fixing", "verifying", "pushing"];
export const finishedStatuses: RunStatus[] = ["needs_input", "prepared", "ready_for_test", "failed", "cancelled", "pr_raised", "merged", "closed"];

/** Appends a progress step for a run; the chat console streams these as they happen. */
export async function emitRunEvent(
  runId: string,
  step: string,
  message: string,
  options: { level?: "info" | "warning" | "error"; data?: Record<string, unknown> } = {},
  db: Queryable = pool,
): Promise<void> {
  await db.query(
    "INSERT INTO run_events (run_id, step, level, message, data) VALUES ($1, $2, $3, $4, $5)",
    [runId, step, options.level ?? "info", message.slice(0, 4000), options.data ? JSON.stringify(options.data) : null],
  );
}

export async function setRunStatus(
  runId: string,
  status: RunStatus,
  fields: Record<string, unknown> = {},
  db: Queryable = pool,
  options: { previousStatuses?: readonly RunStatus[]; lease?: Pick<JobContext, "job_id" | "lease_token"> } = {},
): Promise<boolean> {
  const entries = Object.entries(fields);
  const sets = ["status = $2", ...entries.map(([key], index) => `${key} = $${index + 3}`)];
  if (status !== "queued" && !("started_at" in fields)) sets.push("started_at = COALESCE(started_at, now())");
  if (finishedStatuses.includes(status) && !("finished_at" in fields)) sets.push("finished_at = COALESCE(finished_at, now())");
  if (status === "merged" && !("merged_at" in fields)) sets.push("merged_at = COALESCE(merged_at, now())");
  const values: unknown[] = [runId, status, ...entries.map(([, value]) => (value !== null && typeof value === "object" && !(value instanceof Date) ? JSON.stringify(value) : value))];
  const conditions = ["id = $1"];
  if (options.previousStatuses) {
    values.push(options.previousStatuses);
    conditions.push(`status = ANY($${values.length}::varchar[])`);
  }
  if (options.lease) {
    values.push(options.lease.job_id, options.lease.lease_token, settings.WORKER_LEASE_SECONDS);
    conditions.push(`EXISTS (SELECT 1 FROM jobs WHERE id = $${values.length - 2} AND status = 'running'
      AND lease_token = $${values.length - 1} AND locked_at > now() - make_interval(secs => $${values.length}))`);
  }
  const updated = await db.query(`UPDATE agent_runs SET ${sets.join(", ")} WHERE ${conditions.join(" AND ")}`, values);
  if (updated.rowCount) observeRunStatus(runId, status);
  if (updated.rowCount && db === pool) currentLogger().info({
    event: finishedStatuses.includes(status) ? "run.finished" : "run.status_changed",
    run_id: runId, outcome: status,
  }, `Run ${status}`);
  return Boolean(updated.rowCount);
}

export async function postAssistantMessage(sessionId: string | null, content: string, runId: string | null = null, db: Queryable = pool, data?: Record<string, unknown>): Promise<void> {
  if (!sessionId) return;
  await db.query("INSERT INTO chat_messages (session_id, role, content, run_id, data) VALUES ($1, 'assistant', $2, $3, $4)", [sessionId, content, runId, data ? JSON.stringify(data) : null]);
  await db.query("UPDATE chat_sessions SET updated_at = now() WHERE id = $1", [sessionId]);
}

export async function runStatus(runId: string): Promise<RunStatus | null> {
  const result = await pool.query<{ status: RunStatus }>("SELECT status FROM agent_runs WHERE id = $1", [runId]);
  return result.rows[0]?.status ?? null;
}
