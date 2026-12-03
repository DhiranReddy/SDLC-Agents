import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { pool } from "../../src/db.js";
import { retryDeadJob } from "../../src/jobs/queue.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { listRecoveryRuns, recoveryHistory, stopAbandonedRun } from "../../src/runs/recovery.js";
import { startFix } from "../../src/runs/service.js";

let fixture: SeedResult;
let user: AuthenticatedUser;
let runId: string;
let jobId: number;
before(async () => {
  fixture = await seedE2E({ E2E_EMAIL: `recovery-${randomUUID()}@example.test`, E2E_PROJECT: "Recovery fixture" });
  user = { id: fixture.user_id, org_id: fixture.org_id, email: fixture.email, name: null, role: "super_admin", session_id: randomUUID() };
  runId = (await startFix(user, { project_id: fixture.project_id,
    user_request: { title: "Recover fixture", description: "An isolated recovery test", kind: "bug" } })).run_id;
  const job = await pool.query<{ id: string }>("SELECT id FROM jobs WHERE kind = 'fix_run' AND payload->>'run_id' = $1", [runId]);
  jobId = Number(job.rows[0].id);
});
after(async () => {
  if (fixture) {
    await pool.query("DELETE FROM jobs WHERE payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE org_id = $1)", [fixture.org_id]);
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  await pool.end();
});

test("recovery is tenant/admin scoped and refuses queued or live work even with explicit approval", async () => {
  await assert.rejects(listRecoveryRuns({ ...user, role: "contributor" }), /Only Super admins/);
  assert.deepEqual(await listRecoveryRuns({ ...user, org_id: randomUUID() }), []);
  await assert.rejects(recoveryHistory({ ...user, org_id: randomUUID() }, runId), /Run not found/);
  await pool.query("UPDATE agent_runs SET heartbeat_at = now() - interval '1 day' WHERE id = $1", [runId]);
  await assert.rejects(stopAbandonedRun(user, runId, { approved: true, expected_status: "queued" }), /queued or still owns/);
  await pool.query("UPDATE jobs SET status = 'running', locked_at = now(), lease_token = gen_random_uuid() WHERE id = $1", [jobId]);
  await pool.query("UPDATE agent_runs SET status = 'fixing' WHERE id = $1", [runId]);
  await assert.rejects(stopAbandonedRun(user, runId, { approved: true, expected_status: "fixing" }), /queued or still owns/);
  const rows = await listRecoveryRuns(user);
  assert.equal(rows.find((row) => row.id === runId)?.can_stop, false);
});

test("concurrent recovery invalidates only an expired lease once and cannot replay a fix job", async () => {
  await pool.query("UPDATE jobs SET locked_at = now() - interval '1 day' WHERE id = $1", [jobId]);
  await assert.rejects(stopAbandonedRun(user, runId, { approved: false, expected_status: "fixing" }), /Explicit approval/);
  const rows = await listRecoveryRuns(user);
  assert.equal(rows.find((row) => row.id === runId)?.can_stop, true);
  const results = await Promise.allSettled([
    stopAbandonedRun(user, runId, { approved: true, expected_status: "fixing" }),
    stopAbandonedRun(user, runId, { approved: true, expected_status: "fixing" }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const job = await pool.query<{ status: string; lease_token: string | null }>("SELECT status, lease_token FROM jobs WHERE id = $1", [jobId]);
  assert.equal(job.rows[0].status, "dead");
  assert.equal(job.rows[0].lease_token, null);
  await assert.rejects(retryDeadJob(jobId), /cannot be replayed/);
  const history = await recoveryHistory(user, runId);
  assert.ok(history.some((event) => event.event === "manual_reconciliation"));
  assert.ok(history.some((event) => event.event === "run_recovery"));
  const audit = await pool.query("SELECT 1 FROM audit_log WHERE org_id = $1 AND action = 'run.reconcile'", [user.org_id]);
  assert.equal(audit.rowCount, 1);
});
