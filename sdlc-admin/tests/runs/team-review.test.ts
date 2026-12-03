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
  await pool.end();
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
  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      assert.equal(url.hostname, "api.github.com");
      if (init?.method === "POST") prWrites++;
      return Response.json({ commit: { sha: "b".repeat(40) } });
    };
    await assert.rejects(raisePullRequest(admin, runId), /remote branch changed/);
    assert.equal(prWrites, 0);
    assert.equal((await getRun(teamId, runId)).status, "ready_for_test");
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
