import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import pino from "pino";
import { settings } from "../../src/config.js";
import { pool } from "../../src/db.js";
import {
  backoffSeconds, enqueueJob, listJobs, processJobById, processNextJob, recoverStaleJobs, registerJobHandler, retryDeadJob, type JobContext,
} from "../../src/jobs/queue.js";
import { recoverStuckRuns } from "../../src/jobs/recovery.js";
import { observability, requestIdOptions } from "../../src/observability/http.js";
import { activeStatuses, setRunStatus } from "../../src/runs/events.js";

const tag = randomUUID().slice(0, 8);
const log = pino({ level: "silent" });
const flaky = `test_flaky_${tag}`;
const ok = `test_ok_${tag}`;
const hold = `test_hold_${tag}`;
const targeted = `test_targeted_${tag}`;
const abandoned: string[] = [];
const processedMarkers: number[] = [];
let org: string;
let project: string;

registerJobHandler(flaky, {
  run: async () => {
    throw new Error("downstream unavailable");
  },
  onAbandoned: async (payload, error) => {
    abandoned.push(`${String(payload.n)}:${error}`);
  },
});
registerJobHandler(ok, { run: async () => undefined });
registerJobHandler(targeted, { run: async (payload) => { processedMarkers.push(Number(payload.marker)); } });

async function job(id: number) {
  const result = await pool.query<{ status: string; attempts: number; last_error: string | null; finished_at: Date | null; wait: number; request_id: string | null }>(
    "SELECT status, attempts, last_error, finished_at, request_id, extract(epoch FROM run_after - now())::float8 AS wait FROM jobs WHERE id = $1",
    [id],
  );
  return result.rows[0];
}

async function run(status: string, ageSeconds: number, heartbeatAgeSeconds: number | null): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, project_id, status, ticket_snapshot, base_branch, created_at, started_at, heartbeat_at)
     VALUES ($1, $2, $3, '{}', 'main', now() - make_interval(secs => $4), now() - make_interval(secs => $4),
             CASE WHEN $5::float8 IS NULL THEN NULL ELSE now() - make_interval(secs => $5::float8) END)
     RETURNING id`,
    [org, project, status, ageSeconds, heartbeatAgeSeconds],
  );
  return result.rows[0].id;
}

before(async () => {
  org = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Jobs test ${tag}`])).rows[0].id;
  project = (await pool.query<{ id: string }>(
    "INSERT INTO projects (org_id, name, default_branch, run_config) VALUES ($1, 'Jobs', 'main', '{}') RETURNING id",
    [org],
  )).rows[0].id;
});

after(async () => {
  await pool.query("DELETE FROM jobs WHERE kind LIKE $1", [`test\\_%\\_${tag}`]);
  await pool.query("DELETE FROM orgs WHERE id = $1", [org]);
  await pool.end();
});

test("backoff doubles per attempt and is capped", () => {
  assert.deepEqual([1, 2, 3, 4].map((attempt) => backoffSeconds(attempt, 30, 3600)), [30, 60, 120, 240]);
  assert.equal(backoffSeconds(20, 30, 3600), 3600);
});

test("a failing job is retried with backoff, then dead-lettered and can be requeued", async () => {
  const id = await enqueueJob(flaky, { n: 1 }, { maxAttempts: 2 });
  assert.equal(await processNextJob(log, [flaky]), id);
  let row = await job(id);
  assert.equal(row.status, "queued");
  assert.equal(row.attempts, 1);
  assert.equal(row.last_error, "downstream unavailable");
  assert.ok(row.wait > 20, `retry should wait ~30s, waited ${row.wait}`);
  assert.equal(await processNextJob(log, [flaky]), null, "not ready before the backoff passes");

  await pool.query("UPDATE jobs SET run_after = now() WHERE id = $1", [id]);
  assert.equal(await processNextJob(log, [flaky]), id);
  row = await job(id);
  assert.equal(row.status, "dead");
  assert.equal(row.attempts, 2);
  assert.ok(row.finished_at);
  assert.deepEqual(abandoned, ["1:downstream unavailable"]);
  assert.ok((await listJobs("dead", 500)).some((dead) => dead.id === id));

  assert.equal(await retryDeadJob(id), true);
  row = await job(id);
  assert.equal(row.status, "queued");
  assert.equal(row.attempts, 0);
  assert.equal(await retryDeadJob(id), false, "only dead jobs can be retried");
});

test("a successful job is marked done", async () => {
  const id = await enqueueJob(ok, {});
  assert.equal(await processNextJob(log, [ok]), id);
  assert.equal((await job(id)).status, "done");
});

test("a hosted worker claims only its requested queued job", async () => {
  processedMarkers.length = 0;
  const first = await enqueueJob(targeted, { marker: 1 });
  const second = await enqueueJob(targeted, { marker: 2 });
  await processJobById(second, log, targeted);
  assert.equal((await job(first)).status, "queued");
  assert.equal((await job(second)).status, "done");
  assert.deepEqual(processedMarkers, [2]);
  await processJobById(first, log, targeted);
  assert.deepEqual(processedMarkers, [2, 1]);
});

test("jobs abandoned by a stopped worker are requeued, or dead-lettered after their last attempt", async () => {
  const insert = (attempts: number) => pool.query<{ id: string }>(
    `INSERT INTO jobs (kind, payload, status, attempts, max_attempts, locked_at)
     VALUES ($1, '{}', 'running', $2, 2, now() - interval '1 hour') RETURNING id`,
    [hold, attempts],
  );
  const retried = Number((await insert(1)).rows[0].id);
  const exhausted = Number((await insert(2)).rows[0].id);
  await recoverStaleJobs(log, 60);
  assert.equal((await job(retried)).status, "queued");
  assert.equal((await job(exhausted)).status, "dead");
});

test("stale hosted fix jobs are redispatched with their request and trace context", async () => {
  const previousWorkerEnabled = settings.GITHUB_ACTIONS_WORKER_ENABLED;
  let sourceId: number | undefined;

  try {
    settings.GITHUB_ACTIONS_WORKER_ENABLED = true;
    const runId = await run("queued", 3600, null);
    const requestId = `stale-${tag}`;
    const traceParent = `00-${randomUUID().replaceAll("-", "")}-0123456789abcdef-01`;
    sourceId = Number((await pool.query<{ id: string }>(
      `INSERT INTO jobs (kind, payload, status, attempts, max_attempts, locked_at, request_id, trace_parent)
       VALUES ('fix_run', $1, 'running', 1, 3, now() - interval '1 hour', $2, $3) RETURNING id`,
      [JSON.stringify({ run_id: runId }), requestId, traceParent],
    )).rows[0].id);

    await recoverStaleJobs(log, 60);
    const dispatch = await pool.query<{ request_id: string | null; trace_parent: string | null }>(
      `SELECT request_id, trace_parent FROM jobs
       WHERE kind = 'github_actions_dispatch' AND payload->>'job_id' = $1`,
      [String(sourceId)],
    );
    assert.equal(dispatch.rows[0]?.request_id, requestId);
    assert.equal(dispatch.rows[0]?.trace_parent, traceParent);
  } finally {
    settings.GITHUB_ACTIONS_WORKER_ENABLED = previousWorkerEnabled;
    if (sourceId !== undefined) {
      await pool.query("DELETE FROM jobs WHERE kind = 'github_actions_dispatch' AND payload->>'job_id' = $1", [String(sourceId)]);
      await pool.query("DELETE FROM jobs WHERE id = $1", [sourceId]);
    }
  }
});

test("a resumed worker cannot overwrite the result of a newer attempt", async () => {
  const kind = `test_lease_${tag}`;
  let release = () => {};
  let entered = () => {};
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  let oldContext: JobContext | undefined;
  registerJobHandler(kind, {
    run: async (_payload, context) => {
      if (context.attempt === 1) {
        oldContext = context;
        entered();
        await paused;
      } else {
        throw new Error("new attempt failed");
      }
    },
  });
  const id = await enqueueJob(kind, {}, { maxAttempts: 3 });
  const first = processNextJob(log, [kind]);
  try {
    await started;
    assert.ok(oldContext);
    await oldContext.assertLease();
    await pool.query("UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = $1", [id]);
    await recoverStaleJobs(log, 60);
    await assert.rejects(oldContext.assertLease(), /no longer owns/);
    await processNextJob(log, [kind]);
    assert.equal((await job(id)).status, "queued");
    release();
    await first;
    const saved = await job(id);
    assert.equal(saved.status, "queued");
    assert.equal(saved.attempts, 2);
    assert.equal(saved.last_error, "new attempt failed");
  } finally {
    release();
    await first;
  }
});

test("worker run updates require a current lease and cannot revive cancelled runs", async () => {
  const runId = await run("fixing", 0, 0);
  const token = randomUUID();
  const id = Number((await pool.query<{ id: string }>(
    `INSERT INTO jobs (kind, payload, status, attempts, locked_at, lease_token)
     VALUES ($1, $2, 'running', 1, now(), $3) RETURNING id`,
    [hold, JSON.stringify({ run_id: runId }), token],
  )).rows[0].id);
  const options = { previousStatuses: activeStatuses, lease: { job_id: id, lease_token: token } };
  assert.equal(await setRunStatus(runId, "verifying", {}, pool, options), true);
  assert.equal(await setRunStatus(runId, "cancelled", {}, pool, { previousStatuses: activeStatuses }), true);
  assert.equal(await setRunStatus(runId, "ready_for_test", {}, pool, options), false);
  await pool.query("UPDATE agent_runs SET status = 'fixing' WHERE id = $1", [runId]);
  await pool.query("UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = $1", [id]);
  assert.equal(await setRunStatus(runId, "pushing", {}, pool, options), false);
  await pool.query("UPDATE jobs SET locked_at = now() WHERE id = $1", [id]);
  await pool.query("UPDATE jobs SET lease_token = $2 WHERE id = $1", [id, randomUUID()]);
  assert.equal(await setRunStatus(runId, "pushing", {}, pool, options), false);
  assert.equal((await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [runId])).rows[0].status, "fixing");
});

test("a stale started fix job is abandoned rather than silently retried", async () => {
  const started = await run("pushing", 3600, 3600);
  const queued = await run("queued", 3600, null);
  const abandonedFixes: Array<{ id: string; error: string }> = [];
  registerJobHandler("fix_run", {
    run: async () => undefined,
    onAbandoned: async (payload, error) => { abandonedFixes.push({ id: String(payload.run_id), error }); },
  });
  const insert = async (runId: string) => Number((await pool.query<{ id: string }>(
    `INSERT INTO jobs (kind, payload, status, attempts, max_attempts, locked_at)
     VALUES ('fix_run', $1, 'running', 1, 3, now() - interval '1 hour') RETURNING id`,
    [JSON.stringify({ run_id: runId })],
  )).rows[0].id);
  const startedJob = await insert(started);
  const queuedJob = await insert(queued);
  try {
    await recoverStaleJobs(log, 60);
    assert.equal((await job(startedJob)).status, "dead");
    assert.equal((await job(queuedJob)).status, "queued");
    assert.equal(abandonedFixes.length, 1);
    assert.equal(abandonedFixes[0].id, started);
    assert.match(abandonedFixes[0].error, /may already have been pushed/);
  } finally {
    await pool.query("DELETE FROM jobs WHERE id = ANY($1::bigint[])", [[startedJob, queuedJob]]);
  }
});

test("runs whose worker lease expired are failed; live or still-queued runs are left alone", async () => {
  const stuck = await run("fixing", 3600, 3600);
  const legacy = await run("verifying", 3600, null);
  const live = await run("fixing", 3600, 5);
  const waiting = await run("queued", 3600, null);
  await pool.query("INSERT INTO jobs (kind, payload) VALUES ($1, $2)", [hold, JSON.stringify({ run_id: waiting })]);

  await recoverStuckRuns(log, 300);
  const rows = await pool.query<{ id: string; status: string; error: string | null }>(
    "SELECT id, status, error FROM agent_runs WHERE id = ANY($1::uuid[])",
    [[stuck, legacy, live, waiting]],
  );
  const status = Object.fromEntries(rows.rows.map((row) => [row.id, row]));
  for (const id of [stuck, legacy]) {
    assert.equal(status[id].status, "failed");
    assert.match(status[id].error ?? "", /stopped responding/);
  }
  assert.equal(status[live].status, "fixing");
  assert.equal(status[waiting].status, "queued");
  const events = await pool.query("SELECT 1 FROM run_events WHERE run_id = $1 AND step = 'failed' AND level = 'error'", [stuck]);
  assert.equal(events.rowCount, 1);
});

test("the request id is carried into jobs enqueued while handling a request", async () => {
  const app = Fastify({ logger: false, ...requestIdOptions });
  app.register(observability);
  app.post("/enqueue", async () => ({ id: await enqueueJob(hold, { from: "request" }) }));
  try {
    const response = await app.inject({ method: "POST", url: "/enqueue", headers: { "x-request-id": `req-${tag}` }, payload: { a: 1 } });
    assert.equal(response.headers["x-request-id"], `req-${tag}`);
    assert.equal((await job((response.json() as { id: number }).id)).request_id, `req-${tag}`);
  } finally {
    await app.close();
  }
});
