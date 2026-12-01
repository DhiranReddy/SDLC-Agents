import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { listAccessibleRepositories } from "../../src/connections/repositories.js";
import { saveConnection } from "../../src/connections/service.js";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";

let orgId: string;
let user: AuthenticatedUser;

before(async () => {
  const tag = randomUUID();
  orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`GitHub test ${tag}`])).rows[0].id;
  const email = `github-${tag}@example.test`;
  const id = (await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, name, role, github_id) VALUES ($1, $2, 'GitHub test', 'developer', $3) RETURNING id",
    [orgId, email, tag],
  )).rows[0].id;
  user = { id, org_id: orgId, email, name: "GitHub test", role: "developer", session_id: randomUUID() };
});

after(async () => {
  await pool.query("DELETE FROM audit_log WHERE org_id = $1", [orgId]);
  await pool.query("DELETE FROM orgs WHERE id = $1", [orgId]);
  await pool.end();
});

test("a saved GitHub sign-in connection lists public and private repositories without reconnecting", async () => {
  await saveConnection(user, "github",
    { access_token: "test-token", refresh_token: null, expires_at: null, scope: "repo read:user user:email" },
    { account_id: "123", account_name: "octocat", metadata: {} }, { keepExisting: true });

  const listing = await listAccessibleRepositories(user, "github", async (input, init) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/user/repos");
    assert.equal(url.searchParams.get("visibility"), "all");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
    return Response.json([
      { full_name: "octocat/public", html_url: "https://github.com/octocat/public", private: false, permissions: { push: true } },
      { full_name: "octocat/private", html_url: "https://github.com/octocat/private", private: true, permissions: { push: true } },
    ]);
  });
  assert.deepEqual(listing.items.map(({ full_name, private: isPrivate }) => ({ full_name, private: isPrivate })), [
    { full_name: "octocat/public", private: false },
    { full_name: "octocat/private", private: true },
  ]);
});

test("an account without a GitHub connection is asked to connect one", async () => {
  const other: AuthenticatedUser = { ...user, id: randomUUID() };
  await assert.rejects(listAccessibleRepositories(other, "github"), /Connect your GitHub account first/);
});
