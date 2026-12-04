import { settings } from "../config.js";
import { pool } from "../db.js";
import { purgeExpiredArtifacts } from "../evidence/service.js";
import { purgeExpiredIndexes } from "../intelligence/service.js";
import { maintenancePurged } from "../observability/metrics.js";
import { removeQueuedBlobs } from "../storage/deletions.js";

export interface RetentionPolicy {
  runEventsDays: number;
  unsentAttachmentHours: number;
  doneJobsDays: number;
}

export const retentionFromSettings = (): RetentionPolicy => ({
  runEventsDays: settings.RETENTION_RUN_EVENTS_DAYS,
  unsentAttachmentHours: settings.RETENTION_UNSENT_ATTACHMENT_HOURS,
  doneJobsDays: settings.RETENTION_DONE_JOBS_DAYS,
});

const BATCH = 5000;
const LOCK_KEY = "sdlc-agent-maintenance";

async function deleteAll(sql: string, params: unknown[] = []): Promise<number> {
  return (await pool.query(sql, params)).rowCount ?? 0;
}

/** Deletes in batches so a large backlog does not hold long locks. `select` must return ids and use `LIMIT $1`. */
async function deleteBatched(table: string, select: string, params: unknown[]): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await deleteAll(`DELETE FROM ${table} WHERE id IN (${select})`, [BATCH, ...params]);
    total += deleted;
    if (deleted < BATCH) return total;
  }
}

/**
 * Removes data past its retention: used or expired email tokens, expired or long-revoked sign-in sessions, expired
 * OAuth states and rate-limit windows, attachments never sent, old run progress events (runs themselves are kept),
 * finished jobs, expired evidence, and blobs whose rows are gone. Dead-lettered jobs are kept for inspection.
 */
export async function purgeExpiredData(policy: RetentionPolicy = retentionFromSettings()): Promise<Record<string, number>> {
  const purged: Record<string, number> = {};
  purged.email_tokens = await deleteAll("DELETE FROM email_tokens WHERE used_at IS NOT NULL OR expires_at < now()");
  purged.auth_sessions = await deleteAll(
    "DELETE FROM auth_sessions WHERE expires_at < now() OR absolute_expires_at < now() OR revoked_at < now() - interval '7 days'",
  );
  purged.oauth_states = await deleteAll("DELETE FROM oauth_states WHERE expires_at < now()");
  purged.notification_connection_requests = await deleteAll("DELETE FROM notification_connection_requests WHERE expires_at < now()");
  purged.rate_limits = await deleteAll("DELETE FROM rate_limits WHERE reset_at < now()");
  const unsent = await pool.query<{ storage_key: string | null }>(
    "DELETE FROM chat_attachments WHERE message_id IS NULL AND created_at < now() - make_interval(secs => $1) RETURNING storage_key",
    [policy.unsentAttachmentHours * 3600],
  );
  purged.chat_attachments = unsent.rowCount ?? 0;
  purged.run_events = await deleteBatched(
    "run_events",
    "SELECT id FROM run_events WHERE created_at < now() - make_interval(days => $2) LIMIT $1",
    [policy.runEventsDays],
  );
  purged.review_diffs = await deleteAll(
    `UPDATE agent_runs SET review_diff = NULL WHERE review_diff IS NOT NULL
     AND status NOT IN ('queued', 'cloning', 'preparing', 'fixing', 'verifying', 'pushing')
     AND COALESCE(finished_at, created_at) < now() - make_interval(days => $1)`,
    [policy.runEventsDays],
  );
  purged.execution_artifacts = await purgeExpiredArtifacts();
  purged.repository_indexes = await purgeExpiredIndexes();
  purged.jobs = await deleteBatched(
    "jobs",
    "SELECT id FROM jobs WHERE status = 'done' AND COALESCE(finished_at, created_at) < now() - make_interval(days => $2) LIMIT $1",
    [policy.doneJobsDays],
  );
  purged.blobs = await removeQueuedBlobs(unsent.rows.flatMap((row) => (row.storage_key ? [row.storage_key] : [])))
    + await removeQueuedBlobs();
  for (const [table, count] of Object.entries(purged)) if (count) maintenancePurged.inc({ table }, count);
  return purged;
}

interface Logger {
  info: (object: object, message?: string) => void;
}

/** One maintenance pass; skipped when another worker holds the maintenance lock. */
export async function runMaintenance(log: Logger, policy: RetentionPolicy = retentionFromSettings()): Promise<Record<string, number> | null> {
  const started = Date.now();
  const client = await pool.connect();
  try {
    const locked = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [LOCK_KEY]);
    if (!locked.rows[0].ok) return null;
    try {
      const purged = await purgeExpiredData(policy);
      log.info({ event: "maintenance.retention_sweep.finished", durationMs: Date.now() - started, purged }, "Retention sweep finished");
      return purged;
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
