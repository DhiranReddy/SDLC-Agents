import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

if (!process.env.DATABASE_URL || !/^\/sdlc_[a-z0-9]+_[a-f0-9]{8}$/i.test(new URL(process.env.DATABASE_URL).pathname)) {
  throw new Error("Quality tests require an explicitly configured isolated task database");
}
const { pool } = await import("../../src/db.js");
const { runMigrations } = await import("../../src/migrate.js");
const { signAccessToken } = await import("../../src/auth/tokens.js");
const { qualityRoutes } = await import("../../src/routes/quality.js");
const { evaluateQuality, saveQualityPolicy, importQualityReport, createQualityException, revokeQualityException } = await import("../../src/quality/service.js");
const { defaultQualityPolicy } = await import("../../src/quality/schemas.js");
const { default: Fastify } = await import("fastify");
const { validatorCompiler, serializerCompiler } = await import("fastify-type-provider-zod");
const { AppError } = await import("../../src/errors.js");
const fixture = randomUUID();
const email = `quality-${fixture}@example.test`;
const sha = "a".repeat(40);
const otherSha = "b".repeat(64);
let orgId = "";
let otherOrgId = "";
let otherProjectId = "";
let projectId = "";
let user: import("../../src/models.js").AuthenticatedUser;
let token = "";
const app = Fastify();
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);
app.setErrorHandler((error, _request, reply) => reply.code(error instanceof AppError ? error.statusCode : 422).send({ detail: error instanceof Error ? error.message : String(error) }));
await app.register(qualityRoutes);
before(async () => {
  await runMigrations({ log: () => undefined });
  orgId = (await pool.query("INSERT INTO orgs(name) VALUES ($1) RETURNING id", [`quality-${fixture}`])).rows[0].id;
  const u = (await pool.query("INSERT INTO users(org_id,google_sub,email,role) VALUES ($1,$2,$3,'super_admin') RETURNING id", [orgId, fixture, email])).rows[0];
  projectId = (await pool.query("INSERT INTO projects(org_id,name,default_branch,run_config) VALUES ($1,$2,'main','{}') RETURNING id", [orgId, `quality-${fixture}`])).rows[0].id;
  otherOrgId = (await pool.query("INSERT INTO orgs(name) VALUES ($1) RETURNING id", [`quality-other-${fixture}`])).rows[0].id;
  otherProjectId = (await pool.query("INSERT INTO projects(org_id,name,default_branch,run_config) VALUES ($1,$2,'main','{}') RETURNING id", [otherOrgId, `quality-other-${fixture}`])).rows[0].id;
  const sessionId = (await pool.query("INSERT INTO auth_sessions(user_id,refresh_token_hash,expires_at,absolute_expires_at,active_org_id) VALUES ($1,$2,now()+interval '1 day',now()+interval '1 day',$3) RETURNING id", [u.id, fixture.replaceAll("-", "").padEnd(64, "0"), orgId])).rows[0].id;
  user = { id: u.id, org_id: orgId, email, name: null, role: "super_admin", session_id: sessionId };
  token = (await signAccessToken({ user_id: u.id, session_id: sessionId })).token;
});
after(async () => {
  await app.close();
  if (orgId) {
    await pool.query("DELETE FROM audit_log WHERE org_id=$1", [orgId]);
    await pool.query("DELETE FROM orgs WHERE id=$1", [orgId]);
  }
  if (otherOrgId) await pool.query("DELETE FROM orgs WHERE id=$1", [otherOrgId]);
  await pool.end();
});
const sarif = (level: "error" | "note") => ({
  version: "2.1.0", runs: [{ tool: { driver: { name: "scanner" } }, results: [{ ruleId: "x", level, message: { text: "finding" } }] }],
});
const policy = { ...defaultQualityPolicy, enabled: true, required_kinds: ["sarif", "coverage", "dependencies"] as const, blocked_severities: ["high"] as const, blocked_licenses: ["GPL-3.0"], minimum_coverage: 80 };
const put = (kind: "sarif" | "coverage" | "dependencies", payload: unknown, commit_sha = sha) => importQualityReport(user, projectId, { kind, payload, commit_sha, source: "fixture" });

test("isolated gate fails closed, uses latest immutable SHA-specific reports, and exceptions expire or revoke", async () => {
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "not_configured");
  await saveQualityPolicy(user, projectId, { ...policy, required_kinds: [...policy.required_kinds], blocked_severities: [...policy.blocked_severities] });
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "failed");
  await put("coverage", { percentage: 90 });
  await put("dependencies", { components: [{ name: "lib", licenses: ["MIT"], vulnerabilities: [] }] });
  await put("sarif", sarif("note"));
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "passed");
  await put("sarif", sarif("error"), otherSha);
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "passed");
  const newest = await put("sarif", sarif("error"));
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "failed");
  const exception = await createQualityException(user, projectId, { commit_sha: sha, target_type: "finding", target_key: `${newest.id}:0`, reason: "accepted", expires_at: new Date(Date.now() + 60_000).toISOString() });
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "passed");
  await pool.query("UPDATE quality_exceptions SET expires_at=now()-interval '1 second' WHERE id=$1", [exception.id]);
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "failed");
  const second = await createQualityException(user, projectId, { commit_sha: sha, target_type: "finding", target_key: `${newest.id}:0`, reason: "accepted again", expires_at: new Date(Date.now() + 60_000).toISOString() });
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "passed");
  await revokeQualityException(user, projectId, second.id);
  assert.equal((await evaluateQuality(orgId, projectId, sha)).status, "failed");
  await assert.rejects(put("coverage", { percentage: 101 }), /Invalid coverage/);
  await assert.rejects(put("sarif", { version: "2.1.0", runs: [] }), /Invalid sarif/);
  await assert.rejects(put("dependencies", { components: [{ name: "lib", licenses: ["MIT"] }] }), /Invalid dependencies/);
  await assert.rejects(put("dependencies", { components: [{ name: "lib", licenses: ["MIT OR ???"], vulnerabilities: [] }] }), /Invalid dependencies/);
  await assert.rejects(evaluateQuality(orgId, projectId, "abc"), /Commit SHA/);
  const audit = await pool.query("SELECT action FROM audit_log WHERE org_id=$1 AND action LIKE 'quality.exception_%'", [orgId]);
  assert.equal(audit.rowCount, 3);
});

test("routes enforce roles, org scope, validate reports, and serialize response", async () => {
  const path = `/projects/${projectId}/quality`;
  const headers = { authorization: `Bearer ${token}` };
  const get = await app.inject({ method: "GET", url: `${path}/policy`, headers });
  assert.equal(get.statusCode, 200);
  assert.equal(get.json().enabled, true);
  const invalid = await app.inject({ method: "POST", url: `${path}/reports`, headers, payload: { commit_sha: sha, kind: "coverage", source: "test", payload: { percentage: -1 } } });
  assert.equal(invalid.statusCode, 400);
  await pool.query("UPDATE team_memberships SET role='contributor' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
  const denied = await app.inject({ method: "PUT", url: `${path}/policy`, headers, payload: policy });
  assert.equal(denied.statusCode, 403);
  const deniedException = await app.inject({ method: "POST", url: `${path}/exceptions`, headers, payload: { commit_sha: sha, target_type: "policy", target_key: "coverage", reason: "x", expires_at: new Date(Date.now() + 60_000).toISOString() } });
  assert.equal(deniedException.statusCode, 403);
  const wrongOrg = await app.inject({ method: "GET", url: `/projects/${otherProjectId}/quality/policy`, headers });
  assert.equal(wrongOrg.statusCode, 404);
  await pool.query("UPDATE team_memberships SET role='super_admin' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
});

test("imports require both team and project push permission", async () => {
  const path = `/projects/${projectId}/quality/reports`;
  const headers = { authorization: `Bearer ${token}` };
  const payload = { commit_sha: sha, kind: "coverage" as const, source: "fixture", payload: { percentage: 100 } };
  const before = await pool.query("SELECT count(*)::int AS count FROM quality_reports WHERE org_id=$1 AND project_id=$2", [orgId, projectId]);
  try {
    await pool.query("UPDATE team_memberships SET role='contributor' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
    assert.equal((await app.inject({ method: "POST", url: path, headers, payload })).statusCode, 403);
    await assert.rejects(importQualityReport({ ...user, role: "contributor" }, projectId, payload), (error: unknown) => error instanceof AppError && error.statusCode === 403);
    await pool.query("UPDATE team_memberships SET role='developer' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
    await pool.query("UPDATE projects SET policy=$2 WHERE id=$1", [projectId, JSON.stringify({ push_roles: ["super_admin"] })]);
    assert.equal((await app.inject({ method: "POST", url: path, headers, payload })).statusCode, 403);
    await assert.rejects(importQualityReport({ ...user, role: "developer" }, projectId, payload), (error: unknown) => error instanceof AppError && error.statusCode === 403);
    const after = await pool.query("SELECT count(*)::int AS count FROM quality_reports WHERE org_id=$1 AND project_id=$2", [orgId, projectId]);
    assert.equal(after.rows[0].count, before.rows[0].count);
  } finally {
    await pool.query("UPDATE projects SET policy='{}' WHERE id=$1", [projectId]);
    await pool.query("UPDATE team_memberships SET role='super_admin' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
  }
});

test("SARIF rule defaults are honored and ambiguous overrides fail closed", async () => {
  const report = { version: "2.1.0", runs: [{
    tool: { driver: { name: "scanner", rules: [{ id: "rule", defaultConfiguration: { level: "error" } }] } },
    results: [{ rule: { id: "rule" }, message: { text: "error by rule default" } }],
  }] };
  await put("sarif", report);
  assert.match((await evaluateQuality(orgId, projectId, sha)).reasons.join(" "), /high severity/);
  await assert.rejects(put("sarif", { ...report, runs: [{ ...report.runs[0], invocations: [{ executionSuccessful: true, ruleConfigurationOverrides: [{}] }] }] }), /Invalid sarif/);
});

test("CycloneDX licenses and findings block and publication lock serializes mutations", async () => {
  await put("dependencies", { bomFormat: "CycloneDX", specVersion: "1.5", components: [{ name: "lib", "bom-ref": "lib", licenses: [{ expression: "MIT OR GPL-3.0" }] }] });
  assert.match((await evaluateQuality(orgId, projectId, sha)).reasons.join(" "), /GPL-3.0/);
  assert.match((await evaluateQuality(orgId, projectId, sha)).reasons.join(" "), /vulnerability results were not included/);
  await put("dependencies", { bomFormat: "CycloneDX", specVersion: "1.5", components: [{ name: "lib", licenses: [{ license: { name: "custom license" } }] }], vulnerabilities: [] });
  assert.match((await evaluateQuality(orgId, projectId, sha)).reasons.join(" "), /License UNKNOWN/);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM projects WHERE org_id=$1 AND id=$2 FOR UPDATE", [orgId, projectId]);
    let completed = false;
    const pending = put("coverage", { percentage: 70 }).then(() => { completed = true; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(completed, false);
    assert.equal((await evaluateQuality(orgId, projectId, sha, client)).reasons.some((r) => r.includes("Coverage")), false);
    await client.query("COMMIT");
    await pending;
    assert.match((await evaluateQuality(orgId, projectId, sha)).reasons.join(" "), /Coverage/);
  } finally { client.release(); }
});
