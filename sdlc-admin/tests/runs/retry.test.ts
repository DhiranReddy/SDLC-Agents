import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { E2E_DEFAULTS, seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { platformServer } from "../../src/agent/servers/platform.js";
import { McpToolbox } from "../../src/agent/toolbox.js";
import { createSession } from "../../src/auth/sessions.js";
import { createChatSession } from "../../src/chat/service.js";
import { pool } from "../../src/db.js";
import { buildApp } from "../../src/main.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { cancelRun, getRun, retryRun, startFix } from "../../src/runs/service.js";

let fixture: SeedResult;
let user: AuthenticatedUser;
let sourceId: string;
let sourceChatId: string;
let headers: { authorization: string };
const app = buildApp();
const originalFetch = globalThis.fetch;

before(async () => {
  fixture = await seedE2E({ E2E_EMAIL: `retry-${randomUUID()}@example.test`, E2E_PROJECT: "Contextual retry" });
  const session = await createSession(fixture.user_id, {});
  user = { id: fixture.user_id, org_id: fixture.org_id, email: fixture.email, name: null, role: "super_admin", session_id: session.session_id };
  globalThis.fetch = async () => { throw new Error("Retry tests must never contact live providers"); };
  sourceChatId = (await createChatSession(user)).session.id;
  const source = await startFix(user, {
    project_id: fixture.project_id,
    chat_session_id: sourceChatId,
    model: "oc:original-model",
    instructions: "Preserve the public API",
    user_request: {
      title: "Handle missing profiles",
      description: "Render the account page when a profile is unavailable.",
      kind: "enhancement",
      acceptance_criteria: ["The page renders.", "Existing accounts are unaffected."],
    },
  });
  sourceId = source.run_id;
  await pool.query("UPDATE agent_runs SET status = 'failed', review_target = $2 WHERE id = $1", [
    sourceId,
    JSON.stringify({ source_run_id: randomUUID(), branch: "feature/prior-review", head_sha: "1".repeat(40), pr_number: 14, pr_url: "https://github.com/e2e-org/e2e-repo/pull/14" }),
  ]);
  const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: fixture.email, password: E2E_DEFAULTS.password } });
  assert.equal(login.statusCode, 200);
  headers = { authorization: `Bearer ${login.json<{ access_token: string }>().access_token}` };
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (fixture) {
    await pool.query("DELETE FROM jobs WHERE payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE org_id = $1)", [fixture.org_id]);
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  await app.close();
});

test("approved retry retains the original model and requirements, not client-reconstructed context", async () => {
  const denied = await app.inject({ method: "POST", url: `/runs/${sourceId}/retry`, headers, payload: { approved: false } });
  assert.equal(denied.statusCode, 400);
  const response = await app.inject({
    method: "POST", url: `/runs/${sourceId}/retry`, headers,
    payload: { approved: true, instructions: "Preserve the API and add unavailable-profile coverage." },
  });
  assert.equal(response.statusCode, 202, response.body);
  const result = response.json<{ run_id: string; source_run_id: string }>();
  assert.equal(result.source_run_id, sourceId);
  const retried = await getRun(user.org_id, result.run_id);
  assert.equal(retried.model_id, "oc:original-model");
  assert.equal(retried.ticket.request?.kind, "enhancement");
  assert.equal(retried.ticket.request?.description, "Render the account page when a profile is unavailable.");
  assert.equal(retried.ticket.acceptance_criteria, "The page renders.\nExisting accounts are unaffected.");
  assert.equal(retried.instructions, "Preserve the API and add unavailable-profile coverage.");
  assert.equal(retried.chat_session_id, null, "REST retry must not silently attach to the source private conversation");
  const approval = await pool.query<{ review_target: unknown }>("SELECT review_target FROM agent_runs WHERE id = $1", [result.run_id]);
  assert.equal(approval.rows[0].review_target, null, "Retry must not inherit approval to write to an existing PR");
  assert.equal((await getRun(user.org_id, sourceId)).status, "failed");
  const audit = await pool.query("SELECT detail FROM audit_log WHERE org_id = $1 AND action = 'run.retry' AND detail->>'source_run_id' = $2", [user.org_id, sourceId]);
  assert.equal(audit.rowCount, 1);
  await cancelRun(user, result.run_id);
});

test("clarification requires an answer and preserves project concurrency, tenant and approval boundaries", async () => {
  await assert.rejects(retryRun({ ...user, org_id: randomUUID() }, sourceId, { approved: true }), /Run not found/);
  await pool.query("UPDATE agent_runs SET status = 'needs_input', summary = 'Should unavailable profiles render?' WHERE id = $1", [sourceId]);
  await assert.rejects(retryRun(user, sourceId, { approved: true }), /Provide an answer/);
  await assert.rejects(retryRun(user, sourceId, { approved: true, instructions: "   " }), /Provide an answer/);
  const results = await Promise.allSettled([
    retryRun(user, sourceId, { approved: true, instructions: "Yes, render the page." }),
    retryRun(user, sourceId, { approved: true, instructions: "Yes, render the page." }),
  ]);
  const succeeded = results.filter((result) => result.status === "fulfilled");
  assert.equal(succeeded.length, 1);
  for (const result of succeeded) {
    if (result.status === "fulfilled") await cancelRun(user, result.value.run_id);
  }
  await pool.query("UPDATE agent_runs SET status = 'ready_for_test' WHERE id = $1", [sourceId]);
  await assert.rejects(retryRun(user, sourceId, { approved: true }), /Only the requester or a team developer/);
  await pool.query("UPDATE agent_runs SET status = 'failed' WHERE id = $1", [sourceId]);
});

test("chat retry retains the original worker model even when the chat model changed", async () => {
  const toolbox = await McpToolbox.connect([platformServer({ user, session_id: null, model: "oc:different-chat-model" })]);
  try {
    const denied = await toolbox.call("retry_fix", { run_id: sourceId, approved: false });
    assert.equal(denied.is_error, true);
    const response = await toolbox.call("retry_fix", { run_id: sourceId, approved: true, instructions: "Include a regression test." });
    assert.equal(response.is_error, false, response.text);
    const result = JSON.parse(response.text) as { run_id: string };
    const run = await getRun(user.org_id, result.run_id);
    assert.equal(run.model_id, "oc:original-model");
    assert.equal(run.instructions, "Preserve the public API\n\nAdditional guidance:\nInclude a regression test.");
    await cancelRun(user, result.run_id);
  } finally {
    await toolbox.close();
  }
});

test("a completed run stream drains every page before completion and resumes without losing events", async () => {
  await pool.query("DELETE FROM run_events WHERE run_id = $1", [sourceId]);
  await pool.query(
    `INSERT INTO run_events (run_id, step, level, message)
     SELECT $1, 'fixing', 'info', 'Activity ' || n FROM generate_series(1, 1005) n`,
    [sourceId],
  );
  const timeline = await app.inject({ method: "GET", url: `/runs/${sourceId}/events`, headers });
  assert.equal(timeline.statusCode, 200, timeline.body);
  const timelineItems = timeline.json<{ items: Array<{ run_id: string }> }>().items;
  assert.equal(timelineItems.length, 500);
  assert.ok(timelineItems.every((event) => event.run_id === sourceId));

  const response = await app.inject({ method: "GET", url: `/runs/${sourceId}/events/stream`, headers });
  assert.equal(response.statusCode, 200);
  const ids = [...response.body.matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
  assert.equal(ids.length, 1005);
  assert.equal(new Set(ids).size, 1005);
  assert.ok(response.body.indexOf("Activity 1005") < response.body.indexOf("event: complete"));
  const resumed = await app.inject({ method: "GET", url: `/runs/${sourceId}/events/stream?after_id=${ids[999]}`, headers });
  assert.equal(resumed.statusCode, 200);
  assert.deepEqual([...resumed.body.matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1])), ids.slice(1000));
});

test("chat retry cannot bypass a plan still awaiting the user's decision", async () => {
  const plan = await pool.query<{ id: string }>(
    "INSERT INTO chat_messages (session_id, role, content, kind, data) VALUES ($1, 'assistant', 'Pending plan', 'plan', $2) RETURNING id",
    [sourceChatId, JSON.stringify({ status: "pending" })],
  );
  const toolbox = await McpToolbox.connect([platformServer({ user, session_id: sourceChatId })]);
  try {
    const response = await toolbox.call("retry_fix", { run_id: sourceId, approved: true });
    assert.equal(response.is_error, true);
    assert.match(response.text, /plan is waiting/);
    const active = await pool.query("SELECT 1 FROM agent_runs WHERE project_id = $1 AND status = 'queued'", [fixture.project_id]);
    assert.equal(active.rowCount, 0);
  } finally {
    await toolbox.close();
    await pool.query("DELETE FROM chat_messages WHERE id = $1", [plan.rows[0].id]);
  }
});
