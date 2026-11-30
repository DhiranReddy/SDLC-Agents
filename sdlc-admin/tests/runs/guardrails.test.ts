import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { pool } from "../../src/db.js";
import { AppError } from "../../src/errors.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { assertNoActiveRun, startFix } from "../../src/runs/service.js";
import { assertWithinBudget, BudgetExhausted } from "../../src/usage/service.js";

const tag = randomUUID().slice(0, 8);
const orgs: string[] = [];

async function setup(name: string, budget: number | null) {
  const org = (await pool.query<{ id: string }>("INSERT INTO orgs (name, monthly_token_budget) VALUES ($1, $2) RETURNING id", [`${name} ${tag}`, budget])).rows[0].id;
  orgs.push(org);
  const email = `${name}-${tag}@guardrails-test.example`;
  const userId = (await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1, $2, $3, 'developer', 'test') RETURNING id",
    [org, email, name],
  )).rows[0].id;
  const project = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, name, default_branch, run_config) VALUES ($1, 'Payments', 'main', '{}') RETURNING id", [org])).rows[0].id;
  const user: AuthenticatedUser = { id: userId, org_id: org, email, name, role: "developer", session_id: randomUUID() };
  return { org, user, project };
}

async function addRun(org: string, project: string, user: string, status: string, tokens = 0) {
  return (await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, project_id, requested_by_id, status, ticket_snapshot, base_branch, input_tokens, output_tokens)
     VALUES ($1, $2, $3, $4, '{"ticket_id":"BUG-7"}', 'main', $5, 0) RETURNING id`,
    [org, project, user, status, tokens],
  )).rows[0].id;
}

let reachable = true;
before(async () => {
  try {
    await pool.query("SELECT monthly_token_budget FROM orgs LIMIT 1");
  } catch {
    reachable = false;
  }
});

after(async () => {
  if (reachable && orgs.length) {
    await pool.query("DELETE FROM audit_log WHERE org_id = ANY($1::uuid[])", [orgs]);
    await pool.query("DELETE FROM orgs WHERE id = ANY($1::uuid[])", [orgs]);
  }
  await pool.end();
});

test("an exhausted monthly token budget refuses new fix runs and chat turns with 402", async (t) => {
  if (!reachable) return t.skip("database not reachable");
  const { org, user, project } = await setup("budget", 1_000);
  await assertWithinBudget(org);
  await addRun(org, project, user.id, "failed", 1_000);

  await assert.rejects(assertWithinBudget(org), (error: unknown) => {
    assert.ok(error instanceof BudgetExhausted);
    assert.equal(error.statusCode, 402);
    assert.match(error.message, /used its monthly AI token budget \(1,000 of 1,000 tokens\)/);
    assert.match(error.message, /resets on \d{4}-\d{2}-01/);
    return true;
  });
  await assert.rejects(startFix(user, { project_id: project, ticket_id: "BUG-8" }), (error: unknown) => error instanceof AppError && error.statusCode === 402);

  // Usage from earlier months does not count, and no budget means unlimited.
  const nextMonth = new Date();
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 15);
  await assertWithinBudget(org, pool, nextMonth);
  await pool.query("UPDATE orgs SET monthly_token_budget = NULL WHERE id = $1", [org]);
  await assertWithinBudget(org);
});

test("only one active run per project: starting another returns 409 naming the active run", async (t) => {
  if (!reachable) return t.skip("database not reachable");
  const { org, user, project } = await setup("active", null);
  await addRun(org, project, user.id, "ready_for_test");
  await assertNoActiveRun(project);

  const active = await addRun(org, project, user.id, "fixing");
  await assert.rejects(startFix(user, { project_id: project, ticket_id: "BUG-9" }), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.statusCode, 409);
    assert.match(error.message, new RegExp(`Payments already has an active fix run for BUG-7 \\(run ${active}, fixing\\)`));
    return true;
  });
});
