import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";

if (!process.env.DATABASE_URL || !/^\/sdlc_[a-z0-9]+_[a-f0-9]{8}$/i.test(new URL(process.env.DATABASE_URL).pathname)) {
  throw new Error("Intelligence tests require an explicitly configured isolated task database");
}
const { pool } = await import("../../src/db.js");
const { runMigrations } = await import("../../src/migrate.js");
const { captureRepositoryIndex, searchRunIndex, repositoryPlanningContext, purgeExpiredIndexes } = await import("../../src/intelligence/service.js");
const { intelligenceRoutes } = await import("../../src/routes/intelligence.js");
const { signAccessToken } = await import("../../src/auth/tokens.js");
const { AppError } = await import("../../src/errors.js");
const { default: Fastify } = await import("fastify");
const { validatorCompiler, serializerCompiler } = await import("fastify-type-provider-zod");

const fixture = randomUUID();
const root = path.resolve("tests", "intelligence", `fixture-${fixture}`);
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
let orgId = "";
let otherOrg = "";
let runId = "";
let otherRun = "";
let token = "";
let user: import("../../src/models.js").AuthenticatedUser;
let firstSha = "";
let secondSha = "";
const app = Fastify();
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);
app.setErrorHandler((error, _request, reply) => reply.code(error instanceof AppError ? error.statusCode : 400).send({ detail: error instanceof Error ? error.message : String(error) }));
await app.register(intelligenceRoutes);

before(async () => {
  await runMigrations({ log: () => undefined });
  orgId = (await pool.query("INSERT INTO orgs(name) VALUES($1) RETURNING id", [`index-${fixture}`])).rows[0].id;
  otherOrg = (await pool.query("INSERT INTO orgs(name) VALUES($1) RETURNING id", [`index-other-${fixture}`])).rows[0].id;
  const uid = (await pool.query("INSERT INTO users(org_id,google_sub,email,role) VALUES($1,$2,$3,'super_admin') RETURNING id", [orgId, fixture, `${fixture}@example.test`])).rows[0].id;
  const sessionId = (await pool.query("INSERT INTO auth_sessions(user_id,refresh_token_hash,expires_at,absolute_expires_at,active_org_id) VALUES($1,$2,now()+interval '1 day',now()+interval '1 day',$3) RETURNING id", [uid, fixture.replaceAll("-", "").padEnd(64, "0"), orgId])).rows[0].id;
  user = { id: uid, org_id: orgId, email: `${fixture}@example.test`, name: null, role: "super_admin", session_id: sessionId };
  token = (await signAccessToken({ user_id: uid, session_id: sessionId })).token;
  const createRun = async (org: string) => {
    const project = (await pool.query("INSERT INTO projects(org_id,name,default_branch,run_config,policy) VALUES($1,$2,'main','{}',$3) RETURNING id", [org, fixture, JSON.stringify({ protected_paths: ["protected/**"] })])).rows[0].id;
    return (await pool.query("INSERT INTO agent_runs(org_id,project_id,ticket_snapshot,base_branch) VALUES($1,$2,'{}','main') RETURNING id", [org, project])).rows[0].id as string;
  };
  runId = await createRun(orgId);
  otherRun = await createRun(otherOrg);
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "tests"));
  await mkdir(path.join(root, "protected"));
  git("init", "-q");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  await writeFile(path.join(root, "src", "widget.ts"), "export const widget = 'first version';\n");
  await writeFile(path.join(root, "tests", "widget.test.ts"), "test('widget', () => {});\n");
  await writeFile(path.join(root, "protected", "hidden.ts"), "widget protected\n");
  await writeFile(path.join(root, "src", "credentials.ts"), "widget filename secret\n");
  await writeFile(path.join(root, "src", "leak.ts"), "const password = 'hidden-password-value'; // widget\n");
  await writeFile(path.join(root, "src", "binary.ts"), Buffer.from([0, 1, 2, 119, 105, 100, 103, 101, 116]));
  await writeFile(path.join(root, "src", "large.ts"), `widget${"x".repeat(65_000)}`);
  git("add", ".");
  const oid = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: "src/widget.ts", encoding: "utf8" }).trim();
  git("update-index", "--add", "--cacheinfo", `120000,${oid},link.ts`);
  git("commit", "-qm", "first");
  firstSha = git("rev-parse", "HEAD");
  await captureRepositoryIndex(orgId, runId, root, firstSha);
  await writeFile(path.join(root, "src", "widget.ts"), "export const widget = 'uncommitted';\n");
});
after(async () => {
  await app.close();
  if (orgId) await pool.query("DELETE FROM orgs WHERE id=$1", [orgId]);
  if (otherOrg) await pool.query("DELETE FROM orgs WHERE id=$1", [otherOrg]);
  await pool.end();
  await rm(root, { recursive: true, force: true });
});

test("indexes immutable commit objects, excludes unsafe files and records bounds", async () => {
  await captureRepositoryIndex(orgId, runId, root, firstSha);
  const count = await pool.query("SELECT count(*)::int AS n FROM repository_indexes WHERE run_id=$1", [runId]);
  assert.equal(count.rows[0].n, 1);
  const result = await searchRunIndex(user, runId, { query: "widget" });
  assert.equal(result.commit_sha, firstSha);
  assert.equal(result.truncated, true);
  assert.match(result.truncation_reasons.join(" "), /per-file/);
  assert.ok(result.excluded_count >= 5);
  assert.deepEqual(result.matches.map((item) => item.path), ["src/widget.ts", "tests/widget.test.ts"]);
  assert.match(result.matches[0].excerpt!, /first version/);
  assert.ok(result.relevant_tests.some((item) => item.path === "tests/widget.test.ts"));
  assert.match(result.advisory, /not a dependency graph/);
  const stored = JSON.stringify((await pool.query("SELECT files FROM repository_indexes WHERE run_id=$1", [runId])).rows);
  assert.doesNotMatch(stored, /hidden-password-value|widget protected|filename secret|uncommitted/);
  await assert.rejects(captureRepositoryIndex(orgId, runId, root, "b".repeat(40)), /HEAD/);
  await assert.rejects(captureRepositoryIndex(otherOrg, runId, root, firstSha), /Run not found/);
});

test("planning context is bounded, commit-scoped, advisory and only references lexical matches", async () => {
  const context = await repositoryPlanningContext(orgId, runId, "Fix the widget behaviour");
  assert.match(context, new RegExp(firstSha));
  assert.match(context, /src\/widget\.ts/);
  assert.match(context, /tests\/widget\.test\.ts/);
  assert.match(context, /untrusted reference data/);
  assert.match(context, /advisory/);
  assert.doesNotMatch(context, /first version|hidden-password-value|protected\/hidden/);
  assert.ok(context.length <= 4000);
  assert.match(await repositoryPlanningContext(orgId, runId, "nonexistentword"), /No lexical matches/);
  assert.match(await repositoryPlanningContext(orgId, runId, "fix the"), /No usable lexical search terms/);
  await assert.rejects(repositoryPlanningContext(orgId, otherRun, "widget"), /Run not found/);
  const row = (await pool.query("SELECT files FROM repository_indexes WHERE run_id=$1 AND commit_sha=$2", [runId, firstSha])).rows[0];
  const files = Array.from({ length: 30 }, (_, index) => ({ path: `many/${index}${"x".repeat(220)}.ts`, text: "longmatch" }));
  try {
    await pool.query("UPDATE repository_indexes SET files=$3 WHERE run_id=$1 AND commit_sha=$2", [runId, firstSha, JSON.stringify(files)]);
    const bounded = await repositoryPlanningContext(orgId, runId, "longmatch");
    assert.ok(bounded.length <= 4000);
    assert.match(bounded, /additional paths omitted/);
  } finally {
    await pool.query("UPDATE repository_indexes SET files=$3 WHERE run_id=$1 AND commit_sha=$2", [runId, firstSha, JSON.stringify(row.files)]);
  }
});

test("preserves separate commits and defaults to latest capture", async () => {
  git("add", "src/widget.ts");
  git("commit", "-qm", "second");
  secondSha = git("rev-parse", "HEAD");
  await captureRepositoryIndex(orgId, runId, root, secondSha);
  assert.equal((await searchRunIndex(user, runId, { query: "widget" })).commit_sha, secondSha);
  assert.match((await searchRunIndex(user, runId, { query: "widget", commit_sha: firstSha })).matches[0].excerpt!, /first version/);
  assert.match((await searchRunIndex(user, runId, { query: "widget", commit_sha: secondSha })).matches[0].excerpt!, /uncommitted/);
  await assert.rejects(searchRunIndex(user, otherRun, { query: "widget" }), /Run not found/);
  await assert.rejects(searchRunIndex(user, runId, { query: "widget", commit_sha: "b".repeat(40) }), /No repository index/);
  await pool.query("UPDATE projects SET policy=$2 WHERE id=(SELECT project_id FROM agent_runs WHERE id=$1)", [runId, JSON.stringify({ protected_paths: ["src/**"] })]);
  assert.ok(!(await searchRunIndex(user, runId, { query: "widget", commit_sha: firstSha })).matches.some((item) => item.path === "src/widget.ts"));
});

test("route requires auth, validates input and isolates tenants", async () => {
  const url = `/runs/${runId}/intelligence`;
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await app.inject({ url: `${url}?query=widget` })).statusCode, 401);
  assert.equal((await app.inject({ url: `${url}?query=`, headers })).statusCode, 400);
  assert.equal((await app.inject({ url: `${url}?query=widget&commit_sha=bad`, headers })).statusCode, 400);
  assert.equal((await app.inject({ url: `/runs/${otherRun}/intelligence?query=widget`, headers })).statusCode, 404);
  const response = await app.inject({ url: `${url}?query=widget&commit_sha=${firstSha}`, headers });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().commit_sha, firstSha);
  assert.equal(response.json().run_id, runId);
});

test("search result limits are explicit", async () => {
  const row = (await pool.query("SELECT files FROM repository_indexes WHERE run_id=$1 AND commit_sha=$2", [runId, secondSha])).rows[0];
  const extra = Array.from({ length: 31 }, (_, index) => ({ path: `many/item${index}.ts`, text: "sharedneedle\n" }));
  const tests = Array.from({ length: 31 }, (_, index) => ({ path: `tests/group${index}/item0.test.ts`, text: "test case\n" }));
  try {
    await pool.query("UPDATE repository_indexes SET files=$3 WHERE run_id=$1 AND commit_sha=$2", [runId, secondSha, JSON.stringify([...row.files, ...extra, ...tests])]);
    const result = await searchRunIndex(user, runId, { query: "sharedneedle" });
    assert.equal(result.matches.length, 30);
    assert.equal(result.results_truncated, true);
    assert.equal(result.relevant_tests.length, 30);
    assert.equal(result.suggestions_truncated, true);
  } finally {
    await pool.query("UPDATE repository_indexes SET files=$3 WHERE run_id=$1 AND commit_sha=$2", [runId, secondSha, JSON.stringify(row.files)]);
  }
});

test("expired indexes are inaccessible and can be physically purged", async () => {
  await pool.query("UPDATE repository_indexes SET created_at=now()-interval '10000 days' WHERE run_id=$1", [runId]);
  assert.match(await repositoryPlanningContext(orgId, runId, "widget"), /missing or expired/);
  await assert.rejects(searchRunIndex(user, runId, { query: "widget" }), /expired/);
  assert.ok(await purgeExpiredIndexes() >= 2);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM repository_indexes WHERE run_id=$1", [runId])).rows[0].n, 0);
});
