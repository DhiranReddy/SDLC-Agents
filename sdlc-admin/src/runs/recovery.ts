import { audit } from "../audit.js";
import { settings } from "../config.js";
import { inTransaction, pool } from "../db.js";
import { conflict, forbidden, notFound } from "../errors.js";
import { hasRole, adminRoles, type AuthenticatedUser } from "../models.js";
import { scanText } from "../secretscan.js";
import { activeStatuses, emitRunEvent, setRunStatus, type RunStatus } from "./events.js";
import { sanitizeSandboxText } from "./workspace.js";
import type { JobStatus } from "../jobs/queue.js";

function assertAdmin(user: AuthenticatedUser) {
  if (!hasRole(user.role, adminRoles)) throw forbidden("Only Super admins can manage worker recovery");
}

function safeMessage(message: string | null): string | null {
  return message === null ? null : message.split(/\r?\n/)
    .map((line) => scanText(line).length ? "[REDACTED: possible credential]" : sanitizeSandboxText(line)).join("\n").slice(0, 4000);
}

export async function listRecoveryRuns(user: AuthenticatedUser, limit = 50, offset = 0) {
  assertAdmin(user);
  const rows = await pool.query<{
    id: string; project_name: string; status: RunStatus; title: string; error: string | null; branch: string | null;
    created_at: Date; last_progress_at: Date; stale: boolean; has_live_job: boolean; job_id: string | null;
    job_status: JobStatus | null; attempts: number | null; last_error: string | null;
  }>(`
    SELECT r.id, p.name AS project_name, r.status, r.ticket_snapshot->>'title' AS title, r.error, r.branch,
      r.created_at, COALESCE(r.heartbeat_at, r.started_at, r.created_at) AS last_progress_at,
      COALESCE(r.heartbeat_at, r.started_at, r.created_at) < now() - make_interval(secs => $2) AS stale,
      EXISTS (SELECT 1 FROM jobs live WHERE live.kind = 'fix_run' AND live.payload->>'run_id' = r.id::text
        AND (live.status = 'queued' OR live.status = 'running' AND live.locked_at > now() - make_interval(secs => $2))) AS has_live_job,
      j.id AS job_id, j.status AS job_status, j.attempts, j.last_error
    FROM agent_runs r JOIN projects p ON p.id = r.project_id
    LEFT JOIN LATERAL (SELECT id, status, attempts, last_error FROM jobs
      WHERE kind = 'fix_run' AND payload->>'run_id' = r.id::text ORDER BY id DESC LIMIT 1) j ON true
    WHERE r.org_id = $1 AND (r.status IN ('failed', 'cancelled') OR r.status = ANY($3))
    ORDER BY r.created_at DESC LIMIT $4 OFFSET $5`,
  [user.org_id, settings.WORKER_LEASE_SECONDS, activeStatuses, limit, offset]);
  return rows.rows.map(({ created_at, last_progress_at, error, last_error, job_id, ...row }) => ({
    ...row, created_at: created_at.toISOString(), last_progress_at: last_progress_at.toISOString(),
    error: safeMessage(error), last_error: safeMessage(last_error), job_id: job_id === null ? null : Number(job_id),
    can_stop: activeStatuses.includes(row.status) && row.stale && !row.has_live_job,
  }));
}

export async function recoveryHistory(user: AuthenticatedUser, runId: string) {
  assertAdmin(user);
  const run = await pool.query("SELECT 1 FROM agent_runs WHERE id = $1 AND org_id = $2", [runId, user.org_id]);
  if (!run.rowCount) throw notFound("Run not found");
  const result = await pool.query<{ id: string; job_id: string | null; event: string; message: string; created_at: Date }>(
    `SELECT e.id, e.job_id, e.event, e.message, e.created_at FROM job_events e JOIN jobs j ON j.id = e.job_id
     WHERE j.kind = 'fix_run' AND j.payload->>'run_id' = $1
     UNION ALL SELECT id, NULL::bigint AS job_id, 'run_recovery' AS event, message, created_at
     FROM run_events WHERE run_id = $1::uuid AND (step = 'recovery' OR data->>'kind' = 'automatic_recovery')
     ORDER BY created_at DESC, id DESC LIMIT 100`, [runId],
  );
  return result.rows.map((row) => ({ ...row, id: Number(row.id), job_id: row.job_id === null ? null : Number(row.job_id),
    message: safeMessage(row.message)!, created_at: row.created_at.toISOString() }));
}

/** Reconciliation invalidates an expired lease. It never replays work or performs remote writes. */
export async function stopAbandonedRun(user: AuthenticatedUser, runId: string, input: { approved: boolean; expected_status: RunStatus }) {
  assertAdmin(user);
  if (!input.approved) throw conflict("Explicit approval is required to stop an abandoned run");
  return inTransaction(async (client) => {
    const result = await client.query<{ status: RunStatus; project_id: string; stale: boolean }>(
      `SELECT status, project_id, COALESCE(heartbeat_at, started_at, created_at) < now() - make_interval(secs => $3) AS stale
       FROM agent_runs WHERE id = $1 AND org_id = $2 FOR UPDATE`, [runId, user.org_id, settings.WORKER_LEASE_SECONDS],
    );
    const run = result.rows[0];
    if (!run) throw notFound("Run not found");
    if (run.status !== input.expected_status || !activeStatuses.includes(run.status) || !run.stale) {
      throw conflict("The run changed or its heartbeat is not expired. Refresh before taking action.");
    }
    const jobs = await client.query<{ id: string; status: string; live: boolean }>(
      `SELECT id, status, (status = 'queued' OR status = 'running' AND locked_at > now() - make_interval(secs => $2)) AS live
       FROM jobs WHERE kind = 'fix_run' AND payload->>'run_id' = $1 AND status IN ('queued', 'running') FOR UPDATE`,
      [runId, settings.WORKER_LEASE_SECONDS],
    );
    if (jobs.rows.some((job) => job.live)) throw conflict("A job is queued or still owns a live lease. Wait or cancel the run instead.");
    const message = `Abandoned run stopped by ${user.email}. No work was replayed. Check the remote repository before starting a new retry; a push already in flight cannot be recalled.`;
    for (const job of jobs.rows) {
      await client.query("UPDATE jobs SET status = 'dead', lease_token = NULL, locked_at = NULL, finished_at = now(), last_error = $2 WHERE id = $1", [job.id, message]);
      await client.query("INSERT INTO job_events (job_id, event, message) VALUES ($1, 'manual_reconciliation', $2)", [job.id, message]);
    }
    const changed = await setRunStatus(runId, "failed", { error: message }, client, { previousStatuses: [run.status] });
    if (!changed) throw conflict("Run changed during recovery");
    await emitRunEvent(runId, "recovery", message, { level: "warning" }, client);
    await audit(user.org_id, user.email, "run.reconcile", { run_id: runId, previous_status: run.status, invalidated_jobs: jobs.rows.map((job) => Number(job.id)) }, client);
    return { run_id: runId, status: "failed" as const };
  });
}
