import { pool, type Queryable } from "../db.js";
import { observeRunStatus } from "../observability/runs.js";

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

export async function setRunStatus(runId: string, status: RunStatus, fields: Record<string, unknown> = {}, db: Queryable = pool): Promise<void> {
  const entries = Object.entries(fields);
  const sets = ["status = $2", ...entries.map(([key], index) => `${key} = $${index + 3}`)];
  if (status !== "queued" && !("started_at" in fields)) sets.push("started_at = COALESCE(started_at, now())");
  if (finishedStatuses.includes(status) && !("finished_at" in fields)) sets.push("finished_at = COALESCE(finished_at, now())");
  await db.query(
    `UPDATE agent_runs SET ${sets.join(", ")} WHERE id = $1`,
    [runId, status, ...entries.map(([, value]) => (value !== null && typeof value === "object" && !(value instanceof Date) ? JSON.stringify(value) : value))],
  );
  observeRunStatus(runId, status);
}

export async function postAssistantMessage(sessionId: string | null, content: string, runId: string | null = null, db: Queryable = pool): Promise<void> {
  if (!sessionId) return;
  await db.query("INSERT INTO chat_messages (session_id, role, content, run_id) VALUES ($1, 'assistant', $2, $3)", [sessionId, content, runId]);
  await db.query("UPDATE chat_sessions SET updated_at = now() WHERE id = $1", [sessionId]);
}

export async function runStatus(runId: string): Promise<RunStatus | null> {
  const result = await pool.query<{ status: RunStatus }>("SELECT status FROM agent_runs WHERE id = $1", [runId]);
  return result.rows[0]?.status ?? null;
}
