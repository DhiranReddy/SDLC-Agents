import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser, UserRole } from "../../src/models.js";
import { estimateCost, parsePrices } from "../../src/usage/prices.js";
import { aggregateUsage, budgetBody, setBudget, usageSummary, windowStart } from "../../src/usage/service.js";

const tag = randomUUID().slice(0, 8);
const now = new Date();
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
let org: string;
let admin: AuthenticatedUser;
let dev: AuthenticatedUser;
let project: string;

async function createUser(name: string, role: UserRole): Promise<AuthenticatedUser> {
  const address = `${name}-${tag}@usage-test.example`;
  const result = await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1, $2, $3, $4, 'test') RETURNING id",
    [org, address, name, role],
  );
  return { id: result.rows[0].id, org_id: org, email: address, name, role, session_id: randomUUID() };
}

async function chatReply(user: AuthenticatedUser, model: string | null, input: number, output: number, at: Date, projectId: string | null = null) {
  const session = await pool.query<{ id: string }>("INSERT INTO chat_sessions (org_id, user_id, project_id) VALUES ($1, $2, $3) RETURNING id", [org, user.id, projectId]);
  await pool.query(
    "INSERT INTO chat_messages (session_id, role, content, model, input_tokens, output_tokens, created_at) VALUES ($1, 'assistant', 'hi', $2, $3, $4, $5)",
    [session.rows[0].id, model, input, output, at],
  );
}

async function fixRun(user: AuthenticatedUser, status: string, input: number, output: number, at: Date) {
  await pool.query(
    `INSERT INTO agent_runs (org_id, project_id, requested_by_id, status, ticket_snapshot, base_branch, input_tokens, output_tokens, created_at)
     VALUES ($1, $2, $3, $4, '{}', 'main', $5, $6, $7)`,
    [org, project, user.id, status, input, output, at],
  );
}

before(async () => {
  const created = await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Usage test ${tag}`]);
  org = created.rows[0].id;
  admin = await createUser("admin", "super_admin");
  dev = await createUser("dev", "developer");
  const p = await pool.query<{ id: string }>("INSERT INTO projects (org_id, name, default_branch, run_config) VALUES ($1, 'Payments', 'main', '{}') RETURNING id", [org]);
  project = p.rows[0].id;

  await chatReply(admin, "claude-opus-5", 1000, 200, daysAgo(0), project);
  await chatReply(dev, "claude-sonnet-4-5", 500, 100, daysAgo(1));
  await chatReply(dev, "claude-sonnet-4-5", 50, 10, daysAgo(45));
  await fixRun(dev, "pr_raised", 10_000, 2_000, daysAgo(2));
  await fixRun(admin, "failed", 0, 0, daysAgo(0));
});

after(async () => {
  await pool.query("DELETE FROM audit_log WHERE org_id = $1", [org]);
  await pool.query("DELETE FROM orgs WHERE id = $1", [org]);
  await pool.end();
});

test("org admins see the whole org's usage broken down by model, project, user and day", async () => {
  const summary = await usageSummary(admin, 30, pool, now);
  assert.equal(summary.scope, "org");
  assert.deepEqual(
    [summary.totals.input_tokens, summary.totals.output_tokens, summary.totals.chat_tokens, summary.totals.run_tokens, summary.totals.chat_replies, summary.totals.runs],
    [11_500, 2_300, 1_800, 12_000, 2, 2],
  );
  assert.deepEqual(summary.by_model.map((row) => [row.label, row.total_tokens, row.requests]), [
    ["Fix runs", 12_000, 2],
    ["Claude Opus 5", 1_200, 1],
    ["Claude Sonnet 4.5", 600, 1],
  ]);
  assert.deepEqual(summary.by_project.map((row) => [row.label, row.total_tokens]), [["Payments", 13_200], ["No project", 600]]);
  assert.deepEqual(summary.by_user.map((row) => [row.label, row.total_tokens]), [["dev", 12_600], ["admin", 1_200]]);
  assert.equal(summary.daily.length, 30);
  assert.equal(summary.daily.at(-1)?.date, now.toISOString().slice(0, 10));
  assert.equal(summary.daily.reduce((sum, day) => sum + day.total_tokens, 0), 13_800);
  assert.deepEqual(summary.runs_by_status, [{ status: "failed", count: 1 }, { status: "pr_raised", count: 1 }]);

  const quarter = await usageSummary(admin, 90, pool, now);
  assert.equal(quarter.totals.total_tokens, 13_860);
});

test("other roles only see their own usage, but the budget's month-to-date is org-wide", async () => {
  const summary = await usageSummary(dev, 30, pool, now);
  assert.equal(summary.scope, "self");
  assert.equal(summary.totals.total_tokens, 12_600);
  assert.deepEqual(summary.by_user.map((row) => row.label), ["dev"]);
  assert.deepEqual(summary.runs_by_status, [{ status: "pr_raised", count: 1 }]);
  assert.ok(summary.budget.month_to_date_tokens >= 1_200);
});

test("budget must be a positive whole number or null, and changes are audited", async () => {
  assert.equal(budgetBody.safeParse({ monthly_token_budget: 0 }).success, false);
  assert.equal(budgetBody.safeParse({ monthly_token_budget: -1 }).success, false);
  assert.equal(budgetBody.safeParse({ monthly_token_budget: 1.5 }).success, false);
  assert.equal(budgetBody.safeParse({}).success, false);
  assert.equal(budgetBody.safeParse({ monthly_token_budget: null }).success, true);

  await setBudget(admin, 100_000);
  const summary = await usageSummary(admin, 7, pool, now);
  assert.equal(summary.budget.monthly_token_budget, 100_000);
  assert.equal(summary.budget.percent_used, Math.round((summary.budget.month_to_date_tokens / 100_000) * 1000) / 10);
  await setBudget(admin, null);
  assert.equal((await usageSummary(admin, 7, pool, now)).budget.percent_used, null);
  const log = await pool.query<{ detail: { from: number | null; to: number | null } }>(
    "SELECT detail FROM audit_log WHERE org_id = $1 AND action = 'usage.budget_update' ORDER BY created_at", [org]);
  assert.deepEqual(log.rows.map((row) => row.detail), [{ from: null, to: 100_000 }, { from: 100_000, to: null }]);
});

test("prices come from USAGE_PRICES; costs are null when unpriced", () => {
  assert.equal(parsePrices(undefined), null);
  assert.equal(parsePrices("not json"), null);
  assert.equal(parsePrices('{"m":{"input":-1,"output":2}}'), null);
  const prices = parsePrices('{"claude-opus-5":{"input":15,"output":75}}');
  assert.deepEqual(prices, { "claude-opus-5": { input: 15, output: 75 } });
  assert.equal(estimateCost(prices!["claude-opus-5"], 1_000_000, 100_000), 22.5);

  const since = windowStart(2, now);
  const today = now.toISOString().slice(0, 10);
  const result = aggregateUsage([
    { day: today, source: "chat", model: "claude-opus-5", project_id: null, user_id: "u", requests: 1, input_tokens: 1_000_000, output_tokens: 0 },
    { day: today, source: "chat", model: "other", project_id: null, user_id: "u", requests: 1, input_tokens: 10, output_tokens: 0 },
    { day: today, source: "run", model: "fix_runs", project_id: null, user_id: "u", requests: 1, input_tokens: 0, output_tokens: 1_000_000 },
  ], { since, days: 2, prices, runModel: "claude-opus-5" });
  assert.equal(result.totals.cost, 90);
  assert.equal(result.totals.cost_partial, true);
  assert.equal(result.by_model.find((row) => row.key === "other")?.cost, null);
  assert.equal(result.daily.length, 2);

  const unpriced = aggregateUsage([], { since, days: 2, prices: null });
  assert.deepEqual([unpriced.totals.cost, unpriced.totals.cost_partial], [null, false]);
});
