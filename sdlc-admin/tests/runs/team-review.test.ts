import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { createSession } from "../../src/auth/sessions.js";
import { pool } from "../../src/db.js";
import { jobHandler, type JobContext } from "../../src/jobs/queue.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { listInbox, markInboxRead, notifyRun, unreadInboxCount } from "../../src/notifications/service.js";
import { assertCurrentApproval, getTeamReview, submitTeamReview } from "../../src/runs/team-review.js";
import { getRun, pushPreparedRun, raisePullRequest, retryRun } from "../../src/runs/service.js";
import { captureReviewDiff } from "../../src/runs/review.js";
import { createChatSession, listMessages, startTurn } from "../../src/chat/service.js";
import { buildApp } from "../../src/main.js";
import { signAccessToken } from "../../src/auth/tokens.js";

if (!process.env.DATABASE_URL || !/^\/sdlc_[a-z0-9]+_[a-f0-9]{8}$/i.test(new URL(process.env.DATABASE_URL).pathname)) {
  throw new Error("Team review tests require an explicitly configured isolated task database");
}

const tag = randomUUID().slice(0, 8);
const patch = (value: string) => `diff --git a/file.txt b/file.txt\n--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-old\n+${value}\n`;
const fixtures: SeedResult[] = [];
let teamId: string;
let projectId: string;
let runId: string;
let contributor: AuthenticatedUser;
let developer: AuthenticatedUser;
let admin: AuthenticatedUser;
let api: ReturnType<typeof buildApp> | undefined;

before(async () => {
  for (const role of ["contributor", "developer", "super_admin"] as const) {
    fixtures.push(await seedE2E({ E2E_EMAIL: `${role}-${tag}@example.test`, E2E_PROJECT: `${role}-${tag}` }));
  }
  teamId = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Review ${tag}`])).rows[0].id;
  const users: AuthenticatedUser[] = [];
  for (const [index, role] of (["contributor", "developer", "super_admin"] as const).entries()) {
    const fixture = fixtures[index];
    await pool.query("INSERT INTO team_memberships (org_id, user_id, role) VALUES ($1, $2, $3)", [teamId, fixture.user_id, role]);
    const session = await createSession(fixture.user_id, {});
    await pool.query("UPDATE auth_sessions SET active_org_id = $1 WHERE id = $2", [teamId, session.session_id]);
    users.push({ id: fixture.user_id, email: fixture.email, name: null, role, org_id: teamId, session_id: session.session_id });
  }
  [contributor, developer, admin] = users;
  projectId = (await pool.query<{ id: string }>(
    "INSERT INTO projects (org_id, name, default_branch, run_config) VALUES ($1, 'Review', 'main', '{}') RETURNING id",
    [teamId],
  )).rows[0].id;
  await pool.query(
    `INSERT INTO repositories (org_id, project_id, provider, url, owner, name, branches, connection_id)
     VALUES ($1, $2, 'github', 'https://github.com/example/review', 'example', 'review', ARRAY['main'],
       (SELECT connection_id FROM repositories WHERE project_id = $3))`,
    [teamId, projectId, fixtures[2].project_id],
  );
  const ticket = { provider: "user_request", ticket_id: "TASK-1", title: "Test", url: null, status: null, acceptance_criteria: null, type: "task", description: "Test" };
  runId = (await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, project_id, requested_by_id, status, ticket_snapshot, base_branch, fix_patch, review_diff, check_results, submitted_fix)
     VALUES ($1, $2, $3, 'prepared', $4, 'main', $5, $6, '[]', '{}') RETURNING id`,
    [teamId, projectId, contributor.id, JSON.stringify(ticket), patch("one"), JSON.stringify(captureReviewDiff(patch("one")))],
  )).rows[0].id;
});

after(async () => {
  if (teamId) {
    await pool.query("DELETE FROM jobs WHERE payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE org_id = $1)", [teamId]);
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [teamId]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [teamId]);
  }
  for (const fixture of fixtures) {
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  if (api) await api.close();
  else await pool.end();
});

test("chat review and push binds explicit confirmation to one revision and commits review plus queue atomically", async () => {
  const savedId = (await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, project_id, requested_by_id, status, ticket_snapshot, base_branch, fix_patch, review_diff, check_results, submitted_fix)
     SELECT org_id, project_id, requested_by_id, 'prepared', ticket_snapshot, base_branch, fix_patch, review_diff, check_results, submitted_fix
     FROM agent_runs WHERE id = $1 RETURNING id`, [runId],
  )).rows[0].id;
  const trigger = `chat_push_failure_${tag}`;
  try {
    const review = await getTeamReview(admin, savedId);
    assert.ok(review.revision);
    const previousProvider = process.env.AGENT_PROVIDER;
    try {
      process.env.AGENT_PROVIDER = "fake";
      const chat = await createChatSession(admin);
      const turn = await startTurn(admin, chat.session.id, `[[tool:push_prepared_fix {"run_id":"${savedId}"}]]`, { mcp_servers: [] });
      const result = await turn.run();
      assert.equal(result.error, null);
      assert.equal(result.assistant_message.run_id, savedId);
      assert.deepEqual(result.assistant_message.data?.push_approval, { run_id: savedId, revision: review.revision, base_branch: "main" });
      const messages = await listMessages(admin, chat.session.id);
      assert.deepEqual(messages.at(-1)?.data?.push_approval, result.assistant_message.data?.push_approval);
      assert.equal((await getTeamReview(admin, savedId)).decision, null, "A chat request must not silently approve");
      assert.equal((await getRun(teamId, savedId)).status, "prepared");
    } finally {
      if (previousProvider === undefined) delete process.env.AGENT_PROVIDER;
      else process.env.AGENT_PROVIDER = previousProvider;
    }

    const app = buildApp();
    api = app;
    const headers = { authorization: `Bearer ${(await signAccessToken({ user_id: admin.id, session_id: admin.session_id })).token}` };
    const confirm = (revision: string) => app.inject({
      method: "POST", url: `/runs/${savedId}/push`, headers, payload: { approval: { approved: true, revision } },
    });
    const stale = await confirm("0".repeat(64));
    assert.equal(stale.statusCode, 409, stale.body);
    assert.match(stale.body, /run changed/);
    const denied = await api.inject({
      method: "POST", url: `/runs/${savedId}/push`,
      headers: { authorization: `Bearer ${(await signAccessToken({ user_id: contributor.id, session_id: contributor.session_id })).token}` },
      payload: { approval: { approved: true, revision: review.revision } },
    });
    assert.equal(denied.statusCode, 403);
    const unconfirmed = await api.inject({
      method: "POST", url: `/runs/${savedId}/push`, headers, payload: { approval: { approved: false, revision: review.revision } },
    });
    assert.equal(unconfirmed.statusCode, 422, unconfirmed.body);
    await pool.query("UPDATE projects SET policy = $2 WHERE id = $1", [projectId, JSON.stringify({ push_roles: [] })]);
    assert.equal((await confirm(review.revision)).statusCode, 403);
    await pool.query("UPDATE projects SET policy = '{}' WHERE id = $1", [projectId]);

    await pool.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.kind = 'fix_run' AND NEW.payload->>'run_id' = '${savedId}' THEN RAISE EXCEPTION 'injected chat push failure'; END IF;
        RETURN NEW;
      END $$`);
    await pool.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
    await assert.rejects(pushPreparedRun(admin, savedId, { approved: true, revision: review.revision }), /injected chat push failure/);
    assert.equal((await getTeamReview(admin, savedId)).decision, null, "Queue failure must also roll back the review");
    assert.equal((await getRun(teamId, savedId)).status, "prepared");
    await pool.query(`DROP TRIGGER ${trigger} ON jobs`);
    await pool.query(`DROP FUNCTION ${trigger}()`);
    const queued = await confirm(review.revision);
    assert.equal(queued.statusCode, 200, queued.body);
    assert.equal(queued.json<{ status: string }>().status, "queued");
    const stored = await pool.query<{ revision: string; jobs: string; reviews: string }>(
      `SELECT push_approved_revision AS revision,
        (SELECT count(*) FROM jobs WHERE kind = 'fix_run' AND payload->>'run_id' = $1) AS jobs,
        (SELECT count(*) FROM run_reviews WHERE run_id = $1::uuid) AS reviews
       FROM agent_runs WHERE id = $1::uuid`, [savedId],
    );
    assert.deepEqual(stored.rows[0], { revision: review.revision, jobs: "1", reviews: "1" });
    assert.equal((await getRun(teamId, savedId)).pr_url, null, "Confirming a push must not create a PR");
  } finally {
    await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON jobs`);
    await pool.query(`DROP FUNCTION IF EXISTS ${trigger}()`);
    await pool.query("UPDATE projects SET policy = '{}' WHERE id = $1", [projectId]);
    await pool.query("UPDATE agent_runs SET status = 'failed' WHERE id = $1", [savedId]);
    await pool.query("DELETE FROM jobs WHERE kind = 'fix_run' AND payload->>'run_id' = $1", [savedId]);
  }
});

test("team decisions bind to saved revisions and enforce current roles before push", async () => {
  const initial = await getTeamReview(developer, runId);
  assert.ok(initial.revision);
  assert.equal(initial.can_review, true);
  assert.equal((await getTeamReview(contributor, runId)).can_review, false);
  await assert.rejects(submitTeamReview(contributor, runId, { revision: initial.revision, decision: "approved" }), /cannot review/);
  await assert.rejects(pushPreparedRun(developer, runId), /explicit review approval/);
  await assert.rejects(submitTeamReview(developer, runId, { revision: initial.revision, decision: "changes_requested" }), /reason/);
  await pool.query("UPDATE agent_runs SET review_diff = jsonb_set(review_diff, '{truncated}', 'true') WHERE id = $1", [runId]);
  const truncated = await getTeamReview(developer, runId);
  assert.ok(truncated.revision);
  await assert.rejects(submitTeamReview(developer, runId, { revision: truncated.revision, decision: "approved" }), /full diff/);
  await pool.query("UPDATE agent_runs SET review_diff = jsonb_set(review_diff, '{truncated}', 'false') WHERE id = $1", [runId]);
  await submitTeamReview(developer, runId, { revision: initial.revision, decision: "approved" });
  await pool.query("UPDATE team_memberships SET role = 'contributor' WHERE user_id = $1 AND org_id = $2", [developer.id, teamId]);
  await assert.rejects(pushPreparedRun(developer, runId), /Only a Solution developer/);
  await pool.query("UPDATE team_memberships SET role = 'developer' WHERE user_id = $1 AND org_id = $2", [developer.id, teamId]);
  await pool.query("UPDATE agent_runs SET fix_patch = $2, review_diff = $3 WHERE id = $1",
    [runId, patch("two"), JSON.stringify(captureReviewDiff(patch("two")))]);
  const changed = await getTeamReview(developer, runId);
  assert.notEqual(changed.revision, initial.revision);
  assert.equal(changed.decision, null);
  assert.equal((await getRun(teamId, runId)).review_status, "pending");
  await assert.rejects(submitTeamReview(developer, runId, { revision: initial.revision, decision: "approved" }), /changed/);
  await assert.rejects(pushPreparedRun(developer, runId), /explicit review approval/);
  assert.ok(changed.revision);
  await submitTeamReview(developer, runId, { revision: changed.revision, decision: "changes_requested", comment: "Please fix" });
  await assert.rejects(pushPreparedRun(developer, runId), /explicit review approval/);
  const retry = await retryRun(contributor, runId, { approved: true, instructions: "Add a test" });
  const revised = await getRun(teamId, retry.run_id);
  assert.match(revised.instructions ?? "", /Please fix/);
  assert.match(revised.instructions ?? "", /Add a test/);
  assert.equal((await getRun(teamId, runId)).status, "prepared");
  await pool.query("UPDATE agent_runs SET status = 'failed' WHERE id = $1", [retry.run_id]);
  await submitTeamReview(developer, runId, { revision: changed.revision, decision: "approved" });
  await pushPreparedRun(developer, runId);
  await pool.query("UPDATE agent_runs SET status = 'ready_for_test', fix_patch = NULL, commit_sha = $2, branch = 'test' WHERE id = $1", [runId, "a".repeat(40)]);
  const published = await getTeamReview(admin, runId);
  assert.notEqual(published.revision, changed.revision);
  assert.equal(published.decision, null);
  assert.equal((await getTeamReview(developer, runId)).can_review, false);
  assert.ok(published.revision);
  await assert.rejects(submitTeamReview(developer, runId, { revision: published.revision, decision: "approved" }), /cannot review/);
  await submitTeamReview(admin, runId, { revision: published.revision, decision: "approved" });
  const originalFetch = globalThis.fetch;
  let prWrites = 0;
  let correctHead = false;
  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      assert.equal(url.hostname, "api.github.com");
      if (init?.method === "POST") {
        prWrites++;
        return Response.json({ html_url: "https://github.com/example/review/pull/42", number: 42 });
      }
      return Response.json({ commit: { sha: (correctHead ? "a" : "b").repeat(40) } });
    };
    await assert.rejects(raisePullRequest(admin, runId), /remote branch changed/);
    assert.equal(prWrites, 0);
    assert.equal((await getRun(teamId, runId)).status, "ready_for_test");
    await pool.query("DELETE FROM run_reviews WHERE run_id = $1 AND revision = $2", [runId, published.revision]);
    const approval = { approved: true, revision: published.revision, branch: "test" };
    await assert.rejects(raisePullRequest(admin, runId, approval), /remote branch changed/);
    assert.equal((await getTeamReview(admin, runId)).decision, null, "A moved remote head must roll back confirmation's review");
    correctHead = true;
    const app = api ?? buildApp();
    api = app;
    const headers = { authorization: `Bearer ${(await signAccessToken({ user_id: admin.id, session_id: admin.session_id })).token}` };
    for (const changed of [{ ...approval, revision: "0".repeat(64) }, { ...approval, branch: "changed-branch" }]) {
      const stale = await app.inject({ method: "POST", url: `/runs/${runId}/pull-request`, headers, payload: { approval: changed } });
      assert.equal(stale.statusCode, 409, stale.body);
    }
    const denied = await app.inject({
      method: "POST", url: `/runs/${runId}/pull-request`,
      headers: { authorization: `Bearer ${(await signAccessToken({ user_id: developer.id, session_id: developer.session_id })).token}` },
      payload: { approval },
    });
    assert.equal(denied.statusCode, 403);
    assert.equal(prWrites, 0, "No PR may be created before valid Superadmin confirmation");
    const created = await app.inject({ method: "POST", url: `/runs/${runId}/pull-request`, headers, payload: { approval } });
    assert.equal(created.statusCode, 200, created.body);
    assert.equal(created.json<{ pr_url: string }>().pr_url, "https://github.com/example/review/pull/42");
    assert.equal(prWrites, 1);
    assert.equal((await getTeamReview(admin, runId)).decision?.decision, "approved");
    const repeated = await app.inject({ method: "POST", url: `/runs/${runId}/pull-request`, headers, payload: { approval } });
    assert.equal(repeated.statusCode, 200);
    assert.equal(repeated.json<{ already_raised: boolean }>().already_raised, true);
    assert.equal(prWrites, 1, "Repeated confirmation must not create another PR");
  } finally {
    globalThis.fetch = originalFetch;
  }
  await pool.query("UPDATE team_memberships SET is_active = false WHERE user_id = $1 AND org_id = $2", [admin.id, teamId]);
  await assert.rejects(getTeamReview(admin, runId), /membership/);
  await assert.rejects(assertCurrentApproval(pool, runId, published.revision), /explicit review approval/);
});

test("inbox is team scoped, deduplicated and revoked recipients are not mailed", async () => {
  await notifyRun(runId, "fix_prepared");
  await notifyRun(runId, "fix_prepared");
  const inbox = await listInbox(developer);
  assert.equal(inbox.filter((item) => item.run_id === runId && item.event === "fix_prepared").length, 1);
  const personal = { ...developer, org_id: fixtures[1].org_id };
  const before = await unreadInboxCount(developer);
  await pool.query("UPDATE auth_sessions SET active_org_id = $1 WHERE id = $2", [personal.org_id, personal.session_id]);
  assert.equal((await listInbox(personal)).some((item) => item.run_id === runId), false);
  assert.equal((await listInbox(developer)).length, 0);
  await markInboxRead(personal);
  await pool.query("UPDATE auth_sessions SET active_org_id = $1 WHERE id = $2", [teamId, developer.session_id]);
  assert.equal(await unreadInboxCount(developer), before);
  const delivery = await pool.query<{ id: string }>(
    `INSERT INTO user_notification_deliveries (user_id, run_id, event, revision_key)
     VALUES ($1, $2, 'fix_prepared', 'revoked-test') RETURNING id`, [developer.id, runId],
  );
  await pool.query("UPDATE team_memberships SET is_active = false WHERE user_id = $1 AND org_id = $2", [developer.id, teamId]);
  await jobHandler("notify_requester")!.run({ delivery_id: delivery.rows[0].id }, {} as JobContext);
  const status = await pool.query<{ status: string }>("SELECT status FROM user_notification_deliveries WHERE id = $1", [delivery.rows[0].id]);
  assert.equal(status.rows[0].status, "skipped");
  assert.equal((await listInbox(developer)).length, 0);
});
