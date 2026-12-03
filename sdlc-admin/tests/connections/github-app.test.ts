import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { jwtVerify } from "jose";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { createSession } from "../../src/auth/sessions.js";
import { settings } from "../../src/config.js";
import { associateInstallation, getInstallation, removeInstallation, repositoryAppToken } from "../../src/connections/github-app.js";
import { listAccessibleRepositories, listRepositoryBranches } from "../../src/connections/repositories.js";
import { saveConnection } from "../../src/connections/service.js";
import { pool } from "../../src/db.js";
import { onboardProject, loadProject, scmClientFor } from "../../src/projects.js";
import { parseRepositoryUrl } from "../../src/scm/repository-url.js";
import type { AuthenticatedUser } from "../../src/models.js";
import type { FetchLike } from "../../src/http.js";
import { githubAppRoutes } from "../../src/routes/github-app.js";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const tag = randomUUID();
const orgs: string[] = [];
let admin: AuthenticatedUser;
let other: AuthenticatedUser;

async function user(): Promise<AuthenticatedUser> {
  const org = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`GitHub App ${tag}`])).rows[0].id;
  orgs.push(org);
  const email = `${randomUUID()}@app.example.test`;
  const id = (await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, name, role, github_id) VALUES ($1, $2, 'App admin', 'super_admin', $3) RETURNING id",
    [org, email, randomUUID()],
  )).rows[0].id;
  const result: AuthenticatedUser = { id, org_id: org, email, name: "App admin", role: "super_admin", session_id: randomUUID() };
  await saveConnection(result, "github",
    { access_token: "oauth-test", refresh_token: null, expires_at: null, scope: "repo" },
    { account_id: "99", account_name: "owner", metadata: {} });
  return result;
}

before(async () => {
  settings.GITHUB_APP_ID = "123";
  settings.GITHUB_APP_SLUG = "test-app";
  settings.GITHUB_APP_PRIVATE_KEY = keys.privateKey.export({ format: "pem", type: "pkcs1" }).toString();
  admin = await user();
  other = await user();
});

after(async () => {
  await pool.query("DELETE FROM audit_log WHERE org_id = ANY($1::uuid[])", [orgs]);
  await pool.query("DELETE FROM orgs WHERE id = ANY($1::uuid[])", [orgs]);
  await pool.end();
});

function association(options: { type?: string; me?: number; role?: string; state?: string; suspended?: boolean } = {}): FetchLike {
  return async (input, init) => {
    const url = new URL(input);
    if (url.pathname === "/app/installations/42") {
      const jwt = new Headers(init?.headers).get("authorization")!.slice(7);
      const { payload } = await jwtVerify(jwt, keys.publicKey, { issuer: "123" });
      assert.equal(payload.iss, "123");
      return Response.json({ id: 42, account: { id: 99, login: "owner", type: options.type ?? "User" }, suspended_at: options.suspended ? "2026-01-01T00:00:00Z" : null });
    }
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer oauth-test");
    if (url.pathname === "/user") return Response.json({ id: options.me ?? 99, login: "person" });
    if (url.pathname === "/user/memberships/orgs/owner") return Response.json({ role: options.role ?? "admin", state: options.state ?? "active" });
    throw new Error(`Unexpected request ${url.pathname}`);
  };
}

test("association requires account ownership or active organization administrator and cannot steal a team's installation", async () => {
  await assert.rejects(associateInstallation(admin, "42", association({ suspended: true })), /unavailable/);
  await assert.rejects(associateInstallation(admin, "42", association({ me: 100 })), /account owner/);
  await assert.rejects(associateInstallation(admin, "42", association({ type: "Organization", role: "member" })), /organization owner/);
  await assert.rejects(associateInstallation(admin, "42", association({ type: "Organization", state: "pending" })), /organization owner/);
  assert.equal((await associateInstallation(admin, "42", association({ type: "Organization" }))).installation?.account_login, "owner");
  await assert.rejects(associateInstallation(other, "42", association()), /already associated with another team/);
  assert.equal(await getInstallation(other.org_id), null);
  await pool.query(
    `INSERT INTO github_app_installations (org_id, installation_id, account_id, account_login, account_type)
     VALUES ($1, 43, 99, 'owner', 'User')`, [other.org_id],
  );
  await assert.rejects(associateInstallation(other, "42", association()), /already associated with another team/);
  assert.equal((await getInstallation(other.org_id))?.installation_id, "43");
  await removeInstallation(other);
  assert.equal((await getInstallation(admin.org_id))?.installation_id, "42");
});

test("App tokens are repository restricted and scoped on every issuance, including later accesses", async () => {
  const ref = parseRepositoryUrl("github", "https://github.com/owner/repo");
  let issued = 0;
  const mock: FetchLike = async (input, init) => {
    assert.equal(new URL(input).pathname, "/app/installations/42/access_tokens");
    assert.deepEqual(JSON.parse(String(init?.body)), { repositories: ["repo"] });
    issued++;
    return Response.json({ token: `token-${issued}`, expires_at: new Date(Date.now() + 3_600_000).toISOString(), repositories: [{ full_name: "owner/repo" }] });
  };
  assert.equal(await repositoryAppToken(admin.org_id, ref, mock), "token-1");
  assert.equal(await repositoryAppToken(admin.org_id, ref, mock), "token-2");
  assert.equal(issued, 2);
  await assert.rejects(repositoryAppToken(admin.org_id, parseRepositoryUrl("github", "https://github.com/other/repo"), mock), /does not belong/);
  await assert.rejects(repositoryAppToken(admin.org_id, ref, async () => Response.json({
    token: "unscoped", expires_at: new Date(Date.now() + 3600000).toISOString(),
    repositories: [{ full_name: "owner/other" }],
  })), /restricted/);
  await assert.rejects(repositoryAppToken(admin.org_id, ref, async () => Response.json({ message: "no access" }, { status: 403 })), /denied access/);
  await assert.rejects(repositoryAppToken(admin.org_id, ref, async () => Response.json({ message: "uninstalled" }, { status: 404 })), /not found/);
});

test("repository picker, branches, onboarding and later SCM access use the installation without OAuth fallback", async () => {
  let issued = 0;
  const mock: FetchLike = async (input, init) => {
    const path = new URL(input).pathname;
    if (path === "/app/installations/42/access_tokens") {
      const body = JSON.parse(String(init?.body));
      issued++;
      return Response.json({
        token: `app-${issued}`, expires_at: new Date(Date.now() + 3600000).toISOString(),
        ...(body.repositories ? { repositories: [{ full_name: "owner/repo" }] } : {}),
      });
    }
    assert.match(new Headers(init?.headers).get("authorization") ?? "", /^Bearer app-/);
    if (path === "/installation/repositories") return Response.json({ repositories: [{ full_name: "owner/repo", html_url: "https://github.com/owner/repo", private: true }] });
    if (path === "/repos/owner/repo") return Response.json({ default_branch: "main" });
    if (path === "/repos/owner/repo/branches") return Response.json([{ name: "main" }]);
    if (path === "/repos/owner/repo/branches/main") return Response.json({ commit: { sha: "abc" } });
    if (path === "/repos/owner/repo/git/trees/abc") return Response.json({ tree: [] });
    throw new Error(`Unexpected request ${path}`);
  };
  assert.equal((await listAccessibleRepositories(admin, "github", mock)).items[0].full_name, "owner/repo");
  assert.deepEqual((await listRepositoryBranches(admin, "github", "https://github.com/owner/repo", mock)).items, ["main"]);
  const project = await onboardProject(admin, {
    project_name: `App ${tag}`, provider: "github", repository_url: "https://github.com/owner/repo", branches: ["main"],
  }, mock);
  const loaded = await loadProject(project.id);
  assert.equal(loaded.repository.scm_auth_mode, "github_app");
  assert.equal(loaded.repository.connection_id, null);
  assert.equal((await (await scmClientFor(loaded.repository, mock)).client.getRepository()).default_branch, "main");
  await removeInstallation(admin);
  await assert.rejects(scmClientFor(loaded.repository, mock), /installation is disconnected/);
});

test("installation management routes require a team super admin", async () => {
  const email = `${randomUUID()}@app.example.test`;
  const id = (await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, name, role, github_id) VALUES ($1, $2, 'Developer', 'developer', $3) RETURNING id",
    [admin.org_id, email, randomUUID()],
  )).rows[0].id;
  const developer = await createSession(id, {});
  const adminSession = await createSession(admin.id, {});
  await pool.query("UPDATE auth_sessions SET active_org_id = $1 WHERE user_id = ANY($2::uuid[])", [admin.org_id, [id, admin.id]]);
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.register(githubAppRoutes);
  try {
    for (const method of ["GET", "PUT", "DELETE"] as const) {
      const payload = method === "PUT" ? { installation_id: "42" } : undefined;
      assert.equal((await app.inject({ method, url: "/connections/github-app", payload })).statusCode, 401);
      assert.equal((await app.inject({ method, url: "/connections/github-app", payload, headers: { authorization: `Bearer ${developer.access_token}` } })).statusCode, 403);
    }
    const response = await app.inject({ method: "GET", url: "/connections/github-app", headers: { authorization: `Bearer ${adminSession.access_token}` } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().configured, true);
  } finally {
    await app.close();
  }
});
