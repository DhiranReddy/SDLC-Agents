import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import pino from "pino";
import { pool } from "../../src/db.js";
import {
  backoffSeconds, enqueueJob, listJobs, processNextJob, recoverStaleJobs, registerJobHandler, retryDeadJob,
} from "../../src/jobs/queue.js";
import { recoverStuckRuns } from "../../src/jobs/recovery.js";
import { observability, requestIdOptions } from "../../src/observability/http.js";

const tag = randomUUID().slice(0, 8);
const log = pino({ level: "silent" });
const flaky = `test_flaky_${tag}`;
const ok = `test_ok_${tag}`;
const hold = `test_hold_${tag}`;
const abandoned: string[] = [];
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
