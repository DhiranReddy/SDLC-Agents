import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { startFix } from "../../src/runs/service.js";
import { monitoringRoutes } from "../../src/routes/monitoring.js";
import {
  approveMonitoringProposal, getMonitoringConfig, ingestMonitoringAlert, listMonitoringProposals,
  rejectMonitoringProposal, rotateMonitoringSecret, setMonitoringConfig,
} from "../../src/monitoring/service.js";

const fixture = randomUUID();
let orgId = "", projectId = "", otherProjectId = "", otherOrgId = "", secret = "";
let user: AuthenticatedUser;
const body = {
  delivery_id: "delivery-1", source: "generic", service: "api", environment: "production",
  observedAt: "2025-01-03T00:00:00Z", severity: "high", summary: "Latency elevated",
};
const direct = { kind: "bug" as const, title: "Test", description: "Test" };

before(async () => {
  assert.ok(process.env.DATABASE_URL, "Set DATABASE_URL explicitly to an isolated test database before importing application code");
  orgId = (await pool.query<{ id: string }>("INSERT INTO orgs(name) VALUES ($1) RETURNING id", [`monitor-${fixture}`])).rows[0].id;
  otherOrgId = (await pool.query<{ id: string }>("INSERT INTO orgs(name) VALUES ($1) RETURNING id", [`other-${fixture}`])).rows[0].id;
  const u = (await pool.query<{ id: string; email: string }>(
    "INSERT INTO users(org_id, google_sub, email, role) VALUES ($1,$2,$3,'super_admin') RETURNING id,email",
    [orgId, fixture, `monitor-${fixture}@example.test`],
  )).rows[0];
  const session = (await pool.query<{ id: string }>(
    "INSERT INTO auth_sessions(user_id, refresh_token_hash, expires_at, absolute_expires_at) VALUES ($1,$2,now()+interval '1 day',now()+interval '1 day') RETURNING id",
    [u.id, fixture.replaceAll("-", "").padEnd(64, "0")],
  )).rows[0];
  user = { id: u.id, org_id: orgId, email: u.email, name: null, role: "super_admin", session_id: session.id };
  projectId = (await pool.query<{ id: string }>(
    "INSERT INTO projects(org_id,name,default_branch,run_config) VALUES ($1,$2,'main','{}') RETURNING id", [orgId, `project-${fixture}`],
  )).rows[0].id;
  otherProjectId = (await pool.query<{ id: string }>(
    "INSERT INTO projects(org_id,name,default_branch,run_config) VALUES ($1,$2,'main','{}') RETURNING id", [otherOrgId, `other-${fixture}`],
  )).rows[0].id;
  await pool.query(
    `INSERT INTO repositories(org_id, project_id, provider, url, owner, name, branches)
     VALUES ($1,$2,'github',$3,'test','repo',ARRAY['main'])`, [orgId, projectId, `https://github.com/test/${fixture}`],
  );
  secret = (await rotateMonitoringSecret(user, projectId)).secret;
  await setMonitoringConfig(user, projectId, true);
});

after(async () => {
  if (orgId) {
    await pool.query("DELETE FROM jobs WHERE payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE org_id = $1)", [orgId]);
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [orgId]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [orgId]);
  }
  if (otherOrgId) await pool.query("DELETE FROM orgs WHERE id = $1", [otherOrgId]);
  await pool.end();
});

test("secret authentication, rotation, scoped release and duplicate deliveries", async () => {
  await assert.rejects(ingestMonitoringAlert(projectId, undefined, body), /secret/i);
  await assert.rejects(ingestMonitoringAlert(projectId, `Bearer ${"x".repeat(43)}`, body), /secret/i);
  await assert.rejects(getMonitoringConfig({ ...user, org_id: otherOrgId }, projectId), /not found/i);
  const release = (await pool.query<{ id: string }>(
    "INSERT INTO release_evidence(org_id,project_id,version,environment,status,released_at) VALUES ($1,$2,'v1','production','succeeded','2025-01-01') RETURNING id",
    [otherOrgId, otherProjectId],
  )).rows[0].id;
  await assert.rejects(ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, release_id: release }), /not found/i);
  const first = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, body);
  const retry = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, body);
  const replay = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "another" });
  const sameAlert = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "later", observedAt: "2025-01-03T00:01:00Z" });
  assert.equal(first.duplicate, false);
  assert.equal(retry.proposal_id, first.proposal_id);
  assert.equal(replay.proposal_id, first.proposal_id);
  assert.equal(sameAlert.proposal_id, first.proposal_id);
  assert.equal(sameAlert.duplicate, true);
  await assert.rejects(ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, summary: "different" }), /delivery id/i);
  assert.equal((await pool.query("SELECT id FROM agent_runs WHERE project_id = $1", [projectId])).rowCount, 0);
  const replacement = await rotateMonitoringSecret(user, projectId);
  await assert.rejects(ingestMonitoringAlert(projectId, `Bearer ${secret}`, body), /secret/i);
  secret = replacement.secret;
  assert.deepEqual(await getMonitoringConfig(user, projectId), { enabled: true, configured: true });
});

test("webhook route enforces authentication and bounded strict schema", async () => {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler((error, _request, reply) => {
    const failure = error as Error & { statusCode?: number };
    return reply.status(failure.statusCode ?? 500).send({ detail: failure.message });
  });
  await app.register(monitoringRoutes);
  try {
    const url = `/webhooks/monitoring/${projectId}`;
    assert.equal((await app.inject({ method: "POST", url, payload: body })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${secret}` }, payload: { ...body, extra: "unsupported" } })).statusCode, 400);
    const response = await app.inject({ method: "POST", url, headers: { authorization: `Bearer ${secret}` },
      payload: { ...body, delivery_id: "route", summary: "route event" } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().duplicate, false);
  } finally { await app.close(); }
});

test("redaction, correlation ambiguity and rejection fences late handlers", async () => {
  await pool.query("INSERT INTO release_evidence(org_id,project_id,version,environment,status,released_at) VALUES ($1,$2,'v1','production','succeeded','2025-01-01')", [orgId, projectId]);
  const event = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "d2", summary: "password=secret" });
  let items = (await listMonitoringProposals(user, projectId)).items;
  const item = items.find((x) => x.id === event.proposal_id);
  assert.equal(item.correlation, "candidate");
  assert.match(item.alert.summary, /REDACTED/);
  await pool.query("INSERT INTO release_evidence(org_id,project_id,version,environment,status,released_at) VALUES ($1,$2,'v2','production','succeeded','2025-01-02')", [orgId, projectId]);
  const ambiguous = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "d3", summary: "another alert" });
  items = (await listMonitoringProposals(user, projectId)).items;
  assert.equal(items.find((x) => x.id === ambiguous.proposal_id).correlation, "none");
  const token = randomUUID();
  await pool.query("UPDATE monitoring_proposals SET status='approving',approval_claim_id=$2,approved_by_id=$3 WHERE id=$1", [event.proposal_id, token, user.id]);
  await rejectMonitoringProposal(user, projectId, event.proposal_id);
  await assert.rejects(startFix(user, { project_id: projectId, user_request: direct, incident_claim: { proposal_id: event.proposal_id, claim_token: token } }), /claim/i);
  assert.equal((await pool.query("SELECT id FROM agent_runs WHERE project_id = $1", [projectId])).rowCount, 0);
});

async function blockRunInsertion(work: () => Promise<unknown>, whileBlocked: () => Promise<void>) {
  const blocker = await pool.connect();
  const key = `run-start:${projectId}`;
  let result: Promise<unknown> | undefined;
  try {
    await blocker.query("SELECT pg_advisory_lock(hashtext($1))", [key]);
    const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    result = work().then(() => null, (error: unknown) => error);
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const state = await pool.query<{ waiting: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))
          AND query LIKE '%pg_advisory_xact_lock%') AS waiting`, [pid],
      );
      if (state.rows[0].waiting) { waiting = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(waiting, "Run handler did not reach the transaction fence");
    await whileBlocked();
  } finally {
    await blocker.query("SELECT pg_advisory_unlock(hashtext($1))", [key]);
    blocker.release();
  }
  const outcome = await result;
  assert.ok(outcome instanceof Error, "Blocked run unexpectedly succeeded");
  return outcome;
}

test("rejection and abandoned-claim recovery fence paused run handlers", async () => {
  const rejected = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "blocked-reject", summary: "blocked reject" });
  const rejectedError = await blockRunInsertion(
    () => approveMonitoringProposal(user, projectId, rejected.proposal_id),
    () => rejectMonitoringProposal(user, projectId, rejected.proposal_id).then(() => undefined),
  );
  assert.match(rejectedError.message, /claim/i);

  const recovered = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "blocked-recovery", summary: "blocked recovery" });
  const token = randomUUID();
  await pool.query("UPDATE monitoring_proposals SET status='approving',approval_claim_id=$2,approved_by_id=$3 WHERE id=$1", [recovered.proposal_id, token, user.id]);
  const recoveryError = await blockRunInsertion(
    () => startFix(user, { project_id: projectId, user_request: direct, incident_claim: { proposal_id: recovered.proposal_id, claim_token: token } }),
    async () => { await assert.rejects(approveMonitoringProposal(user, projectId, recovered.proposal_id), /explicitly approve again/i); },
  );
  assert.match(recoveryError.message, /claim/i);
  assert.equal((await pool.query("SELECT id FROM agent_runs WHERE project_id=$1", [projectId])).rowCount, 0);
  assert.equal((await pool.query<{ status: string }>("SELECT status FROM monitoring_proposals WHERE id=$1", [recovered.proposal_id])).rows[0].status, "pending");
});

test("revoked membership and narrowed policy stop a paused approval", async () => {
  const revoked = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "revoked", summary: "revoked" });
  try {
    const revokedError = await blockRunInsertion(
      () => approveMonitoringProposal(user, projectId, revoked.proposal_id),
      async () => { await pool.query("UPDATE team_memberships SET is_active=false WHERE org_id=$1 AND user_id=$2", [orgId, user.id]); },
    );
    assert.match(revokedError.message, /claim/i);
  } finally {
    await pool.query("UPDATE team_memberships SET is_active=true WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
  }
  const narrowed = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "narrowed", summary: "narrowed" });
  const developer = { ...user, role: "developer" as const };
  await pool.query("UPDATE team_memberships SET role='developer' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
  try {
    const policyError = await blockRunInsertion(
      () => approveMonitoringProposal(developer, projectId, narrowed.proposal_id),
      async () => { await pool.query("UPDATE projects SET policy=$2 WHERE id=$1", [projectId, JSON.stringify({ start_roles: ["super_admin"] })]); },
    );
    assert.match(policyError.message, /current role/i);
  } finally {
    await pool.query("UPDATE team_memberships SET role='super_admin' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
    await pool.query("UPDATE projects SET policy='{}' WHERE id=$1", [projectId]);
  }
  assert.equal((await pool.query("SELECT id FROM agent_runs WHERE project_id=$1", [projectId])).rowCount, 0);
});

test("live role policy and concurrent approval are enforced", async () => {
  const event = await ingestMonitoringAlert(projectId, `Bearer ${secret}`, { ...body, delivery_id: "d4", summary: "race" });
  await pool.query("UPDATE projects SET policy=$2 WHERE id=$1", [projectId, JSON.stringify({ start_roles: ["super_admin"] })]);
  await pool.query("UPDATE team_memberships SET role='contributor' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
  const token = randomUUID();
  await pool.query("UPDATE monitoring_proposals SET status='approving',approval_claim_id=$2,approved_by_id=$3 WHERE id=$1", [event.proposal_id, token, user.id]);
  await assert.rejects(startFix(user, { project_id: projectId, user_request: direct, incident_claim: { proposal_id: event.proposal_id, claim_token: token } }), /current role/i);
  await pool.query("UPDATE team_memberships SET role='super_admin' WHERE org_id=$1 AND user_id=$2", [orgId, user.id]);
  await assert.rejects(approveMonitoringProposal(user, projectId, event.proposal_id), /explicitly approve again/i);
  const results = await Promise.allSettled([approveMonitoringProposal(user, projectId, event.proposal_id), approveMonitoringProposal(user, projectId, event.proposal_id)]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  const runs = await pool.query<{ ticket_snapshot: { description: string } }>("SELECT ticket_snapshot FROM agent_runs WHERE project_id=$1", [projectId]);
  assert.equal(runs.rowCount, 1);
  assert.match(runs.rows[0].ticket_snapshot.description, /untrusted data/i);
});
