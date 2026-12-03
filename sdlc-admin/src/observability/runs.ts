import { pool } from "../db.js";
import { runDuration, runsFinished, runsStarted } from "./metrics.js";

/** Outcomes that end a run's execution; later lifecycle states (pr_raised, merged, closed) are not counted again. */
const EXECUTION_OUTCOMES = new Set(["needs_input", "prepared", "ready_for_test", "failed", "cancelled"]);

export function observeRunStarted(): void {
  runsStarted.inc();
}

/** Records run outcome metrics after a status change; never throws or delays the caller. */
export function observeRunStatus(runId: string, status: string): void {
  if (!EXECUTION_OUTCOMES.has(status)) return;
  runsFinished.inc({ status });
  void pool.query<{ seconds: number | null }>(
    "SELECT extract(epoch FROM finished_at - started_at)::float8 AS seconds FROM agent_runs WHERE id = $1",
    [runId],
  ).then((result) => {
    const seconds = result.rows[0]?.seconds;
    if (seconds !== null && seconds !== undefined && seconds >= 0) runDuration.observe({ status }, seconds);
  }).catch(() => undefined);
}
