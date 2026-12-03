import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { listAccessibleJiraProjects } from "../../src/connections/jira-projects.js";
import { saveConnection } from "../../src/connections/service.js";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";

let orgId: string;
let user: AuthenticatedUser;
const sites = [
  { cloud_id: "site-a", url: "https://first.atlassian.net", name: "First site" },
  { cloud_id: "site-b", url: "https://second.atlassian.net", name: "Second site" },
];

before(async () => {
  const tag = randomUUID();
  orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Jira picker ${tag}`])).rows[0].id;
  const email = `jira-${tag}@example.test`;
  const id = (await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, name, role, github_id) VALUES ($1, $2, 'Jira picker', 'super_admin', $3) RETURNING id",
    [orgId, email, tag],
  )).rows[0].id;
  user = { id, org_id: orgId, email, name: "Jira picker", role: "super_admin", session_id: randomUUID() };
  await saveConnection(user, "atlassian",
    { access_token: "jira-picker-test", refresh_token: null, expires_at: null, scope: "read:jira-work" },
    { account_id: tag, account_name: email, metadata: { sites } });
});

after(async () => {
  await pool.query("DELETE FROM audit_log WHERE org_id = $1", [orgId]);
  await pool.query("DELETE FROM orgs WHERE id = $1", [orgId]);
  await pool.end();
});

test("Jira discovery follows pagination on every authorized site and preserves duplicate keys across sites", async () => {
  const requests: string[] = [];
  const result = await listAccessibleJiraProjects(user, async (input, init) => {
    const url = new URL(input);
    requests.push(`${url.pathname}?startAt=${url.searchParams.get("startAt")}`);
    assert.equal(url.origin, "https://api.atlassian.com");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer jira-picker-test");
    assert.equal(url.searchParams.get("status"), "live");
    const startAt = Number(url.searchParams.get("startAt"));
    if (url.pathname.includes("/site-a/")) {
      return Response.json({
        startAt, total: 2, isLast: startAt === 1,
        values: [{ id: String(startAt + 1), key: startAt === 0 ? "PAY" : "WEB", name: startAt === 0 ? "Payments" : "Website" }],
      });
    }
    return Response.json({ startAt: 0, total: 1, isLast: true, values: [{ id: "1", key: "PAY", name: "Payments" }] });
  });
  assert.equal(requests.length, 3);
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.items.filter((item) => item.key === "PAY").map((item) => [item.cloud_id, item.site_url]), [
    ["site-a", "https://first.atlassian.net"], ["site-b", "https://second.atlassian.net"],
  ]);
  assert.ok(requests.some((url) => url.endsWith("startAt=1")));
});

test("Jira discovery uses only the signed-in user's connection", async () => {
  await assert.rejects(listAccessibleJiraProjects({ ...user, id: randomUUID() }, async () => {
    assert.fail("A different user's connection must not be used");
  }), /Connect your Atlassian account first/);
});

test("Jira discovery exposes provider failures instead of returning partial success", async () => {
  await assert.rejects(listAccessibleJiraProjects(user, async (input) => {
    if (input.includes("/site-a/")) return Response.json({ startAt: 0, total: 1, isLast: true, values: [{ id: "1", key: "PAY", name: "Payments" }] });
    return Response.json({ message: "Browse projects permission is required" }, { status: 403 });
  }), /Jira denied access.*Browse projects permission/);
});

test("Jira discovery rejects malformed or non-advancing pagination", async () => {
  await assert.rejects(listAccessibleJiraProjects(user, async () => Response.json({
    startAt: 0, total: 1, isLast: false, values: [],
  })), /pagination did not advance/);
  await assert.rejects(listAccessibleJiraProjects(user, async () => Response.json({
    values: "invalid",
  })), /invalid project listing/);
});

test("Jira discovery returns an empty list when no projects are accessible", async () => {
  const result = await listAccessibleJiraProjects(user, async () => Response.json({ startAt: 0, total: 0, isLast: true, values: [] }));
  assert.deepEqual(result, { items: [] });
});
