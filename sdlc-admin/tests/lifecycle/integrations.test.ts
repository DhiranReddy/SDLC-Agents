import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { startReviewFollowUp, syncRunTicket } from "../../src/lifecycle/service.js";
import { createUserRequestDetails } from "../../src/tickets/common.js";

const tag = randomUUID().replaceAll("-", "");
const originalFetch = globalThis.fetch;
let fixture: SeedResult;
let user: AuthenticatedUser;
let reviewRunId: string;
let ticketRunId: string;
const calls: Array<{ method: string; url: string; content_type: string | undefined; body: string | undefined }> = [];

function json(body: unknown) {
  return Response.json(body);
}

before(async () => {
  fixture = await seedE2E({
    E2E_EMAIL: `lifecycle-${tag}@example.test`,
    E2E_PROJECT: `Lifecycle ${tag}`,
    E2E_BOARDS_URL: "https://boards.test",
  });
  user = {
    id: fixture.user_id,
    org_id: fixture.org_id,
    email: fixture.email,
    name: null,
    role: "super_admin",
    session_id: randomUUID(),
  };
  const request = createUserRequestDetails(
    {
      title: "Handle unavailable user profiles",
      description: "Avoid crashing when a profile is unavailable.",
      kind: "bug",
      acceptance_criteria: ["The page still renders."],
    },
    `TASK-${tag.slice(0, 8)}`,
  );
  const review = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, project_id, requested_by_id, ticket_snapshot, instructions, base_branch, model_id, status, pr_number, pr_url)
     VALUES ($1, $2, $3, $4, 'Keep the fallback behavior', 'main', 'oc:review-model', 'pr_raised', 73, 'https://github.com/e2e-org/e2e-repo/pull/73')
     RETURNING id`,
    [fixture.org_id, fixture.project_id, fixture.user_id, JSON.stringify(request)],
  );
  reviewRunId = review.rows[0].id;

  const ticket = {
    provider: "azure_boards",
    ticket_id: "42",
    url: "https://boards.test/e2e-org/E2E/_workitems/edit/42",
    title: "Document release behavior",
    type: "Task",
    status: "Active",
    priority: null,
    severity: null,
    assignee: null,
    reporter: null,
    labels: [],
    created_at: null,
    updated_at: null,
    description: "Document expected behavior.",
    acceptance_criteria: null,
    steps_to_reproduce: null,
    comments: [],
    attachments: [],
    related: [],
    raw: {},
  };
  const ticketRun = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, project_id, requested_by_id, ticket_snapshot, base_branch, status)
     VALUES ($1, $2, $3, $4, 'main', 'failed') RETURNING id`,
    [fixture.org_id, fixture.project_id, fixture.user_id, JSON.stringify(ticket)],
  );
  ticketRunId = ticketRun.rows[0].id;

  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    calls.push({
      method,
      url,
      content_type: (init?.headers as Record<string, string> | undefined)?.["Content-Type"],
      body: init?.body as string | undefined,
    });
    if (url.includes("/pulls/73/reviews")) {
      return json([{ user: { login: "reviewer" }, body: "Please add an unavailable-profile regression test", submitted_at: "2026-12-01T10:00:00Z" }]);
    }
    if (url.includes("/pulls/73/comments")) {
      return json([{ user: { login: "reviewer" }, body: "Cover this branch", path: "src/profile.ts", line: 18, created_at: "2026-12-01T10:01:00Z" }]);
    }
    if (url.includes("/workItems/42/comments")) return json({ id: 2 });
    if (url.includes("/workitems/42")) return json({ id: 42 });
    throw new Error(`Unexpected external request to ${new URL(url).hostname}${new URL(url).pathname}`);
  };
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (fixture) {
    await pool.query(
      `DELETE FROM jobs WHERE payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE org_id = $1)
       OR payload->>'notification_id' IN (SELECT n.id::text FROM notifications n JOIN notification_channels c ON c.id = n.channel_id WHERE c.org_id = $1)`,
      [fixture.org_id],
    );
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  await pool.end();
});

test("review feedback needs an explicit follow-up request and starts a contextual run without provider writes", async () => {
  calls.length = 0;
  await assert.rejects(startReviewFollowUp(user, reviewRunId, false), /Explicit approval is required/);
  assert.equal(calls.length, 0);

  await pool.query("UPDATE agent_runs SET instructions = $2 WHERE id = $1", [reviewRunId, `Keep the fallback behavior. ${"Additional original context. ".repeat(280)}`]);
  const started = await startReviewFollowUp(user, reviewRunId, true);
  assert.equal(started.source_run_id, reviewRunId);
  assert.equal(started.review_feedback_count, 2);
  const child = await pool.query<{ model_id: string; instructions: string; ticket_snapshot: { title: string } }>(
    "SELECT model_id, instructions, ticket_snapshot FROM agent_runs WHERE id = $1",
    [started.run_id],
  );
  assert.equal(child.rows[0].model_id, "oc:review-model");
  assert.equal(child.rows[0].ticket_snapshot.title, "Handle unavailable user profiles");
  assert.match(child.rows[0].instructions, /Please add an unavailable-profile regression test/);
  assert.match(child.rows[0].instructions, /src\/profile\.ts:18/);
  assert.match(child.rows[0].instructions, /Keep the fallback behavior/);
  assert.ok(child.rows[0].instructions.length <= 8000);
  assert.deepEqual(
    calls.map((call) => call.method),
    ["GET", "GET"],
  );
});

test("ticket comments and status only write after explicit approval and use scoped APIs", async () => {
  calls.length = 0;
  await assert.rejects(syncRunTicket(user, ticketRunId, { approved: false, comment: "Not approved" }), /Explicit approval is required/);
  assert.equal(calls.length, 0);

  const result = await syncRunTicket(user, ticketRunId, { approved: true, comment: "The behavior is documented.", status: "Done" });
  assert.equal(result.provider, "azure_boards");
  assert.equal(result.comment_posted, true);
  assert.equal(result.status, "Done");
  const writes = calls.filter((call) => call.method !== "GET");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].method, "POST");
  assert.match(writes[0].url, /\/workItems\/42\/comments/);
  assert.equal(writes[1].method, "PATCH");
  assert.equal(writes[1].content_type, "application/json-patch+json");
  assert.deepEqual(JSON.parse(writes[1].body ?? "[]"), [{ op: "add", path: "/fields/System.State", value: "Done" }]);
  const audits = await pool.query<{ action: string }>("SELECT action FROM audit_log WHERE org_id = $1 AND action LIKE 'ticket.sync.%' ORDER BY action", [
    fixture.org_id,
  ]);
  assert.deepEqual(
    audits.rows.map((row) => row.action),
    ["ticket.sync.completed", "ticket.sync.requested"],
  );
});

test("existing-PR mode refuses contributors and PRs not on the original feature branch", async () => {
  await assert.rejects(startReviewFollowUp({ ...user, role: "contributor" }, reviewRunId, true, undefined, true), /push permission/);
  const mismatch = async (url: string) => {
    if (url.endsWith("/pulls/73")) return json({
      state: "open", merged: false, html_url: "https://github.com/e2e-org/e2e-repo/pull/73",
      head: { ref: "main", sha: "1".repeat(40), repo: { id: 1 } }, base: { ref: "main", repo: { id: 1 } },
    });
    return globalThis.fetch(url);
  };
  await assert.rejects(startReviewFollowUp(user, reviewRunId, true, mismatch, true), /same-repository PR/);
});
