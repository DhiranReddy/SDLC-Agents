import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import { validatorCompiler } from "fastify-type-provider-zod";
const database = process.env.DATABASE_URL;
if (!database) throw new Error("Evidence tests require an explicit test DATABASE_URL set before importing the application");
const { settings } = await import("../../src/config.js");
if (settings.ENVIRONMENT === "production" || process.env.NODE_ENV === "production") throw new Error("Refusing evidence tests in production");
if (new URL(database).toString() !== new URL(settings.DATABASE_URL).toString()) throw new Error("Evidence tests require DATABASE_URL to match the application pool");
const [
  { signAccessToken }, { pool }, { downloadArtifact, getEvidence, purgeExpiredArtifacts, storeArtifact },
  { runMigrations }, { evidenceRoutes },
] = await Promise.all([
  import("../../src/auth/tokens.js"), import("../../src/db.js"), import("../../src/evidence/service.js"),
  import("../../src/migrate.js"), import("../../src/routes/evidence.js"),
]);
const app = Fastify();
app.setValidatorCompiler(validatorCompiler);
await app.register(evidenceRoutes);
const sha = "a".repeat(40);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]);
let org: string, run: string, token: string, otherToken: string;

async function login(orgId: string): Promise<string> {
  const suffix = randomUUID();
  const user = (await pool.query<{ id: string }>("INSERT INTO users(org_id,google_sub,email,role) VALUES($1,$2,$3,'developer') RETURNING id",
    [orgId, suffix, `${suffix}@example.test`])).rows[0].id;
  const session = (await pool.query<{ id: string }>(`INSERT INTO auth_sessions(user_id,refresh_token_hash,expires_at,absolute_expires_at,active_org_id)
    VALUES($1,$2,now()+interval '1 day',now()+interval '1 day',$3) RETURNING id`, [user, suffix.replace(/-/g, "").padEnd(64, "0"), orgId])).rows[0].id;
  return (await signAccessToken({ user_id: user, session_id: session })).token;
}

before(async () => {
  await runMigrations({ log: () => undefined });
  org = (await pool.query<{ id: string }>("INSERT INTO orgs(name) VALUES('Evidence test') RETURNING id")).rows[0].id;
  const otherOrg = (await pool.query<{ id: string }>("INSERT INTO orgs(name) VALUES('Other team') RETURNING id")).rows[0].id;
  token = await login(org); otherToken = await login(otherOrg);
  const project = (await pool.query<{ id: string }>("INSERT INTO projects(org_id,name,default_branch,run_config) VALUES($1,'Evidence','main','{}') RETURNING id", [org])).rows[0].id;
  run = (await pool.query<{ id: string }>(`INSERT INTO agent_runs(org_id,project_id,status,ticket_snapshot,base_branch,commit_sha,check_results,changed_files,review_diff)
    VALUES($1,$2,'prepared','{}','main',$3,$4,$5,$6) RETURNING id`, [org, project, sha,
    JSON.stringify([{ name: "test", status: "passed", output: "password=legacy-secret" }]),
    JSON.stringify([{ path: "src/a.ts", added: 1, removed: 0 }]),
    JSON.stringify({ truncated: false, files: [{ path: "src/a.ts", previous_path: null, binary: false, lines: [{ text: "not exported" }] }] })])).rows[0].id;
});
after(async () => { await app.close(); await pool.end(); });

test("artifacts validate exact SHA, format and limits; deduplicate and redact reports", async () => {
  const report = { commit_sha: sha, kind: "browser_report" as const, name: "report.json", mime_type: "application/json" as const,
    data: Buffer.from(JSON.stringify({ password: "secret-value", url: "https://example.test/?token=private", output: "Bearer abc123",
      headers: ["Cookie: session=privatecookie"], link: "https://user:privatepass@example.test/" })) };
  const [first, second] = await Promise.all([storeArtifact(run, report), storeArtifact(run, report)]);
  assert.equal(first.id, second.id);
  const downloaded = await downloadArtifact(org, run, first.id);
  assert.doesNotMatch(downloaded.content.toString(), /secret-value|private|abc123/);
  await assert.rejects(storeArtifact(run, { ...report, commit_sha: "b".repeat(40) }), /does not match/);
  await assert.rejects(storeArtifact(run, { ...report, name: "../secret" }), /name/);
  await assert.rejects(storeArtifact(run, { ...report, data: Buffer.from("not json") }), /JSON/);
  await assert.rejects(storeArtifact(run, { ...report, data: Buffer.alloc(2 * 1024 * 1024 + 1) }), /2 MiB/);
  await assert.rejects(storeArtifact(run, { commit_sha: sha, kind: "screenshot", name: "bad.png", mime_type: "image/png", data: Buffer.from("bad") }), /PNG/);
  const image = await storeArtifact(run, { commit_sha: sha, kind: "screenshot", name: "screen.png", mime_type: "image/png", data: png });
  assert.deepEqual((await downloadArtifact(org, run, image.id)).content, png);
  await assert.rejects(downloadArtifact(randomUUID(), run, image.id), /not found/);
  const response = await app.inject({ method: "GET", url: `/runs/${run}/evidence/artifacts/${image.id}`, headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["content-type"], "image/png");
  assert.match(String(response.headers["content-disposition"]), /^attachment;/);
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal((await app.inject({ method: "GET", url: `/runs/${run}/evidence/artifacts/${image.id}`, headers: { authorization: `Bearer ${otherToken}` } })).statusCode, 404);
  await pool.query("UPDATE agent_runs SET commit_sha=$1 WHERE id=$2", ["b".repeat(40), run]);
  await assert.rejects(downloadArtifact(org, run, image.id), /not found/);
  await pool.query("UPDATE agent_runs SET commit_sha=$1 WHERE id=$2", [sha, run]);
});

test("bounded replay orders real events, redacts legacy values, and rejects other teams", async () => {
  await pool.query(`INSERT INTO run_events(run_id,step,message,data,created_at)
    SELECT $1,'verify','password=legacy-secret', '{"access_token":"legacy-token"}', now() + n * interval '1 millisecond'
    FROM generate_series(1,5001) n`, [run]);
  const evidence = await getEvidence(org, run);
  assert.equal(evidence.events.length, 5000);
  assert.equal(evidence.truncated, true);
  assert.ok(evidence.events[0].created_at < evidence.events[1].created_at);
  assert.equal(evidence.source_sha, sha);
  assert.equal(evidence.diff.available, true);
  assert.doesNotMatch(JSON.stringify(evidence), /legacy-secret|legacy-token|not exported/);
  assert.ok(evidence.artifacts.length > 0);
  const unauthorized = await app.inject({ method: "GET", url: `/runs/${run}/evidence` });
  assert.equal(unauthorized.statusCode, 401);
  const other = await app.inject({ method: "GET", url: `/runs/${run}/evidence`, headers: { authorization: `Bearer ${otherToken}` } });
  assert.equal(other.statusCode, 404);
  const own = await app.inject({ method: "GET", url: `/runs/${run}/evidence?download=true`, headers: { authorization: `Bearer ${token}` } });
  assert.equal(own.statusCode, 200);
  assert.match(String(own.headers["content-disposition"]), /^attachment;/);
  assert.equal(own.json().events.length, 5000);
  await pool.query("UPDATE agent_runs SET commit_sha='password=legacy-secret' WHERE id=$1", [run]);
  const legacy = await getEvidence(org, run);
  assert.equal(legacy.source_sha, null);
  assert.doesNotMatch(JSON.stringify(legacy), /legacy-secret/);
  await pool.query("UPDATE agent_runs SET commit_sha=$1 WHERE id=$2", [sha, run]);
});

test("concurrent artifact writes cannot exceed the aggregate per-run quota", async () => {
  const image = Buffer.alloc(2 * 1024 * 1024, 1);
  png.copy(image);
  const results = await Promise.allSettled(Array.from({ length: 6 }, (_, index) =>
    storeArtifact(run, { commit_sha: sha, kind: "screenshot", name: `large-${index}.png`, mime_type: "image/png", data: image })));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 4);
  assert.equal(results.filter((result) => result.status === "rejected").length, 2);
});

test("replay captures legacy patch metadata without importing the run orchestration service", async () => {
  const original = (await pool.query<{ review_diff: unknown }>("SELECT review_diff FROM agent_runs WHERE id=$1", [run])).rows[0].review_diff;
  try {
    await pool.query("UPDATE agent_runs SET review_diff=NULL,fix_patch=$1 WHERE id=$2",
      ["diff --git a/legacy.ts b/legacy.ts\n--- a/legacy.ts\n+++ b/legacy.ts\n@@ -1 +1 @@\n-old\n+password=legacy-secret\n", run]);
    const evidence = await getEvidence(org, run);
    assert.equal(evidence.diff.available, true);
    assert.deepEqual(evidence.diff.files, [{ path: "legacy.ts", previous_path: null, binary: false }]);
    assert.doesNotMatch(JSON.stringify(evidence), /legacy-secret/);
  } finally {
    await pool.query("UPDATE agent_runs SET review_diff=$1,fix_patch=NULL WHERE id=$2", [JSON.stringify(original), run]);
  }
});

test("expired artifacts are purged and older runs report incomplete evidence", async () => {
  await pool.query("UPDATE execution_artifacts SET created_at=now()-interval '1000 days' WHERE run_id=$1", [run]);
  assert.ok(await purgeExpiredArtifacts() > 0);
  await pool.query("UPDATE agent_runs SET created_at=now()-interval '1000 days' WHERE id=$1", [run]);
  const evidence = await getEvidence(org, run);
  assert.equal(evidence.expired, true);
  assert.equal(evidence.artifacts.length, 0);
});
