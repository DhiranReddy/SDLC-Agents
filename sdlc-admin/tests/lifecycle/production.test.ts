import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { assessReadiness, refreshReadiness, savedReadiness } from "../../src/lifecycle/readiness.js";
import { draftBundle, listBundles, publishBundle } from "../../src/lifecycle/bundles.js";
import { deliveryAnalytics, recoveryDurations } from "../../src/lifecycle/analytics.js";
import { createUserRequestDetails } from "../../src/tickets/common.js";
import { setRunStatus } from "../../src/runs/events.js";
import type { FetchLike } from "../../src/http.js";

const tag = randomUUID();
const sha = "a".repeat(40);
let fixture: SeedResult;
let user: AuthenticatedUser;
let runId: string;
function evidence() {
  return {
    pull: { head: { sha, ref: "bugfix/fixture", repo: { id: 1 } }, base: { ref: "main", repo: { id: 1 } }, state: "open" as const, merged: false, mergeable: true, mergeable_state: "clean" },
    checks: { total_count: 1, check_runs: [{ name: "test", head_sha: sha, status: "completed", conclusion: "success", app: { id: 7 } }] },
    statuses: { total_count: 0, statuses: [] as Array<{ context: string; state: string }> },
    reviews: [{ id: 1, user: { login: "reviewer" }, state: "APPROVED", commit_id: sha }],
    protection: { required_status_checks: { checks: [{ context: "test", app_id: 7 }] }, required_pull_request_reviews: { required_approving_review_count: 1 } },
    rules: [],
  };
}
function provider(options: { merged?: boolean; moveHead?: boolean; unavailableProtection?: boolean; failingCheck?: boolean } = {}): FetchLike {
  let pulls = 0;
  return async (url, init) => {
    assert.equal(init?.method ?? "GET", "GET", "Readiness must not write to GitHub");
    const e = evidence();
    if (/\/pulls\/73$/.test(url)) {
      pulls++;
      return Response.json({ ...e.pull, merged: options.merged ?? true, state: options.merged === false ? "open" : "closed",
        head: { ...e.pull.head, sha: options.moveHead && pulls > 1 ? "b".repeat(40) : sha } });
    }
    if (url.includes("/check-runs?")) return Response.json({ ...e.checks, check_runs: e.checks.check_runs.map((check) => ({ ...check, conclusion: options.failingCheck ? "failure" : "success" })) });
    if (url.includes("/status?")) return Response.json(e.statuses);
    if (url.includes("/reviews?")) return Response.json(e.reviews);
    if (url.endsWith("/protection")) return options.unavailableProtection ? Response.json({}, { status: 404 }) : Response.json(e.protection);
    if (url.includes("/rules/branches/")) return Response.json(e.rules);
    throw new Error("Unexpected provider path: " + new URL(url).pathname);
  };
}
before(async () => {
  fixture = await seedE2E({ E2E_EMAIL: `production-${tag}@example.test`, E2E_PROJECT: `Production ${tag}` });
  user = { id: fixture.user_id, org_id: fixture.org_id, email: fixture.email, name: null, role: "super_admin", session_id: randomUUID() };
  const ticket = createUserRequestDetails({ title: "Handle missing profiles", description: "Preserve the page when a profile is unavailable.", kind: "bug", acceptance_criteria: ["The page renders."] }, "TASK-73");
  runId = (await pool.query<{ id: string }>(
    `INSERT INTO agent_runs(org_id,project_id,requested_by_id,status,ticket_snapshot,base_branch,branch,commit_sha,pr_number,check_results)
     VALUES($1,$2,$3,'merged',$4,'main','bugfix/fixture',$5,73,'[{"name":"test","status":"passed"}]') RETURNING id`,
    [user.org_id, fixture.project_id, user.id, JSON.stringify(ticket), sha])).rows[0].id;
});
after(async () => {
  if (fixture) {
    await pool.query("DELETE FROM audit_log WHERE org_id=$1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id=$1", [fixture.org_id]);
  }
  await pool.end();
});
test("readiness requires exact SHA, app-bound required checks and current approvals", () => {
  assert.equal(assessReadiness(evidence()).status, "ready");
  const oldApproval = evidence(); oldApproval.reviews[0].commit_id = "b".repeat(40);
  assert.equal(assessReadiness(oldApproval).status, "blocked");
  const wrongApp = evidence(); wrongApp.checks.check_runs[0].app.id = 99;
  assert.equal(assessReadiness(wrongApp).status, "blocked");
  const wrongSha = evidence(); wrongSha.checks.check_runs[0].head_sha = "b".repeat(40);
  assert.equal(assessReadiness(wrongSha).status, "unknown");
  const truncated = evidence(); truncated.checks.total_count = 101;
  assert.equal(assessReadiness(truncated).status, "unknown");
});
test("missing policy access, dismissed approvals and pending CI never become green", () => {
  const e = evidence();
  assert.equal(assessReadiness({ ...e, protection: null }).status, "unknown");
  assert.equal(assessReadiness({ ...e, rules: null }).status, "unknown");
  e.reviews.push({ ...e.reviews[0], id: 2, state: "DISMISSED" });
  assert.equal(assessReadiness(e).status, "blocked");
  e.checks.check_runs[0].status = "in_progress";
  assert.equal(assessReadiness(e).status, "blocked");
});
test("provider snapshots are scoped, explicitly historical, and reject moving-head confidence", async () => {
  const first = await refreshReadiness(user, runId, provider());
  assert.equal(first.status, "ready");
  assert.equal(first.head_sha, sha);
  assert.equal((await savedReadiness(user, runId)).requires_refresh, true);
  assert.equal((await refreshReadiness(user, runId, provider({ moveHead: true }))).status, "unknown");
  assert.equal((await refreshReadiness(user, runId, provider({ unavailableProtection: true }))).status, "unknown");
  await assert.rejects(savedReadiness({ ...user, org_id: randomUUID() }, runId), /not found/);
});
const draftInput = () => ({
  version: `v-${randomUUID()}`, environment: "staging", run_ids: [runId],
  deployment_checks: ["Confirm the smoke test and previous artifact are available."],
  rollback_instructions: "Use the approved rollback workflow to restore the previous artifact.",
});
test("release bundles preserve missing requirement evidence and need exact explicit publication", async () => {
  const draft = await draftBundle(user, fixture.project_id, draftInput());
  assert.equal(draft.status, "draft");
  assert.equal(draft.content.source_runs[0].requirements[0].status, "unaddressed");
  assert.match(draft.markdown, /Rollback instructions/);
  await assert.rejects(publishBundle({ ...user, role: "developer" }, fixture.project_id, draft.id,
    { approved: true, checks_confirmed: true, content_hash: draft.content_hash }, provider()), /Only Super admins/);
  await assert.rejects(publishBundle(user, fixture.project_id, draft.id,
    { approved: false, checks_confirmed: true, content_hash: draft.content_hash }, provider()), /Explicit/);
  await assert.rejects(publishBundle(user, fixture.project_id, draft.id,
    { approved: true, checks_confirmed: true, content_hash: "0".repeat(64) }, provider()), /changed/);
  await assert.rejects(publishBundle(user, fixture.project_id, draft.id,
    { approved: true, checks_confirmed: true, content_hash: draft.content_hash }, provider({ failingCheck: true })), /not ready/);
  assert.equal((await listBundles(user, fixture.project_id)).find((item) => item.id === draft.id)?.status, "draft");
  const results = await Promise.allSettled([1, 2].map(() => publishBundle(user, fixture.project_id, draft.id,
    { approved: true, checks_confirmed: true, content_hash: draft.content_hash }, provider())));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
});
test("release publication refuses changed source evidence and cross-tenant source runs", async () => {
  const draft = await draftBundle(user, fixture.project_id, draftInput());
  await pool.query("UPDATE agent_runs SET summary='Changed after drafting' WHERE id=$1", [runId]);
  await assert.rejects(publishBundle(user, fixture.project_id, draft.id,
    { approved: true, checks_confirmed: true, content_hash: draft.content_hash }, provider()), /Source evidence changed/);
  await assert.rejects(draftBundle(user, fixture.project_id, { ...draftInput(), run_ids: [randomUUID()] }), /not found/);
  await assert.rejects(listBundles({ ...user, org_id: randomUUID() }, fixture.project_id), /not found/);
});
test("release publication rechecks active admin membership after provider reads", async () => {
  const draft = await draftBundle(user, fixture.project_id, draftInput());
  const fetcher = provider();
  let reads = 0;
  const demoteDuringRead: FetchLike = async (url, init) => {
    const response = await fetcher(url, init);
    if (/\/pulls\/73$/.test(url) && ++reads === 2) {
      await pool.query("UPDATE team_memberships SET role='contributor' WHERE org_id=$1 AND user_id=$2", [user.org_id, user.id]);
    }
    return response;
  };
  try {
    await assert.rejects(publishBundle(user, fixture.project_id, draft.id,
      { approved: true, checks_confirmed: true, content_hash: draft.content_hash }, demoteDuringRead), /Current Super admin/);
  } finally {
    await pool.query("UPDATE team_memberships SET role='super_admin' WHERE org_id=$1 AND user_id=$2", [user.org_id, user.id]);
  }
});
test("analytics preserve unknown cost, stable merge observations and classify only known workflow outcomes", async () => {
  const projectId = (await pool.query<{ id: string }>("INSERT INTO projects(org_id,name,default_branch,run_config) VALUES($1,$2,'main','{}') RETURNING id", [user.org_id, `Metrics ${tag}`])).rows[0].id;
  const saved = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs(org_id,project_id,status,ticket_snapshot,base_branch,input_tokens,created_at)
     VALUES($1,$2,'pr_raised','{}','main',100,now()-interval '2 hours') RETURNING id`, [user.org_id, projectId]);
  await setRunStatus(saved.rows[0].id, "merged");
  const original = (await pool.query<{ merged_at: Date }>("SELECT merged_at FROM agent_runs WHERE id=$1", [saved.rows[0].id])).rows[0].merged_at;
  await setRunStatus(saved.rows[0].id, "merged");
  assert.equal((await pool.query<{ merged_at: Date }>("SELECT merged_at FROM agent_runs WHERE id=$1", [saved.rows[0].id])).rows[0].merged_at.toISOString(), original.toISOString());
  for (const conclusion of ["success", "failure", "cancelled"]) {
    await pool.query(
      `INSERT INTO delivery_actions(org_id,project_id,operation,environment,version,commit_sha,config_revision,repository_url,
       workflow_id,workflow_ref,workflow_sha,status,conclusion,completed_at) VALUES($1,$2,'deploy','production','v1',$3,0,
       'https://github.com/example/repo','deploy.yml','main',$3,'completed',$4,now())`, [user.org_id, projectId, sha, conclusion]);
  }
  const previous = process.env.USAGE_PRICES;
  delete process.env.USAGE_PRICES;
  try {
    const result = await deliveryAnalytics(user, projectId, { days: 7, environment: "production" });
    assert.equal(result.workflow_failure_rate, 0.5);
    assert.equal(result.unclassified_deployments, 1);
    assert.equal(result.lead_time_samples, 1);
    assert.ok(result.request_to_observed_merge_seconds! >= 7200);
    assert.equal(result.estimated_run_cost_usd, null);
    assert.equal(result.spend_per_merged_fix_usd, null);
    assert.equal(result.reported_recovery_seconds, null);
    assert.equal(result.unpriced_runs, 1);
    assert.equal((await deliveryAnalytics(user, projectId, { days: 7, environment: "staging" })).successful_deployments, 0);
    await assert.rejects(deliveryAnalytics({ ...user, role: "contributor" }, projectId, { days: 7, environment: "production" }), /Super admin/);
  } finally { if (previous === undefined) delete process.env.USAGE_PRICES; else process.env.USAGE_PRICES = previous; }
});
test("reported recovery groups repeated degradation and excludes unresolved incidents", () => {
  const at = (hours: number) => new Date(Date.UTC(2026, 11, 1, hours));
  const result = recoveryDurations([
    { service: "api", status: "unhealthy", observed_at: at(1) },
    { service: "api", status: "degraded", observed_at: at(2) },
    { service: "api", status: "healthy", observed_at: at(3) },
    { service: "worker", status: "unhealthy", observed_at: at(4) },
  ]);
  assert.deepEqual(result, { recovered: [7200], unresolved: 1 });
});
