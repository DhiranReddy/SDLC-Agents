import { settings } from "../config.js";
import { pool } from "../db.js";
import { runsFinished, runsRecovered } from "../observability/metrics.js";
import { activeStatuses, emitRunEvent, postAssistantMessage } from "../runs/events.js";
import type { Logger } from "./queue.js";

/**
 * Fails runs left active by a crashed worker: no heartbeat (or start) within the lease, and no queued or running job
 * that would still pick them up. Returns the recovered run ids.
 */
export async function recoverStuckRuns(log: Logger, leaseSeconds = settings.WORKER_LEASE_SECONDS): Promise<string[]> {
  const minutes = Math.max(1, Math.round(leaseSeconds / 60));
  const reason = `The worker running this fix stopped responding (no heartbeat for ${minutes} minute${minutes === 1 ? "" : "s"}), `
    + "so the run was stopped. Check the repository for a branch before retrying; the worker may have pushed changes.";
  const result = await pool.query<{ id: string; chat_session_id: string | null; status: string }>(
    `UPDATE agent_runs r SET status = 'failed', error = $2, finished_at = now()
     FROM (SELECT id, status FROM agent_runs WHERE status = ANY($1)
             AND COALESCE(heartbeat_at, started_at, created_at) < now() - make_interval(secs => $3)
           FOR UPDATE SKIP LOCKED) stuck
     WHERE r.id = stuck.id
       AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.status IN ('queued', 'running') AND j.payload->>'run_id' = r.id::text)
     RETURNING r.id, r.chat_session_id, stuck.status`,
    [activeStatuses, reason, leaseSeconds],
  );
  for (const run of result.rows) {
    log.warn({ run_id: run.id, previous_status: run.status }, "recovered a run abandoned by a stopped worker");
    runsRecovered.inc();
    runsFinished.inc({ status: "failed" });
    try {
      await emitRunEvent(run.id, "failed", reason, { level: "error", data: { kind: "automatic_recovery", previous_status: run.status } });
      await postAssistantMessage(run.chat_session_id, `❌ ${reason}`, run.id);
      // Imported lazily: the notification module registers a job handler and would otherwise form an import cycle.
      const { notifyRun } = await import("../notifications/service.js");
      await notifyRun(run.id, "fix_failed");
    } catch (error) {
      log.error({ err: error, run_id: run.id }, "could not report a recovered run");
    }
  }
  return result.rows.map((row) => row.id);
}
