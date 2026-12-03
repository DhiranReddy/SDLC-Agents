import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { listHealthEvidence, listReleaseEvidence, recordHealthEvidence, recordReleaseEvidence } from "../../src/lifecycle/service.js";

const tag = randomUUID();
let orgId: string;
let projectId: string;
let otherProjectId: string;
let user: AuthenticatedUser;

async function createProject(name: string) {
  const project = await pool.query<{ id: string }>(
    `INSERT INTO projects (org_id, name, default_branch, run_config)
     VALUES ($1, $2, 'main', '{}'::jsonb) RETURNING id`,
    [orgId, `${name} ${tag}`],
  );
  return project.rows[0].id;
}

before(async () => {
  const org = await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Lifecycle evidence ${tag}`]);
  orgId = org.rows[0].id;
  const savedUser = await pool.query<{ id: string; email: string }>(
    `INSERT INTO users (org_id, google_sub, email, role)
     VALUES ($1, $2, $3, 'super_admin') RETURNING id, email`,
    [orgId, `lifecycle-${tag}`, `lifecycle-${tag}@example.test`],
  );
  user = { id: savedUser.rows[0].id, org_id: orgId, email: savedUser.rows[0].email, name: null, role: "super_admin", session_id: randomUUID() };
  projectId = await createProject("Project A");
  otherProjectId = await createProject("Project B");
});

after(async () => {
  if (orgId) {
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [orgId]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [orgId]);
  }
  await pool.end();
});

test("release and health evidence are persisted, scoped, and audit logged", async () => {
  const release = await recordReleaseEvidence(user, projectId, {
    version: "v1.2.3",
    environment: "staging",
    status: "succeeded",
    commit_sha: "a".repeat(40),
    released_at: "2026-12-01T10:00:00.000Z",
  });
  assert.equal(release.version, "v1.2.3");
  assert.equal(release.recorded_by, user.email);

  const evidence = await recordHealthEvidence(user, projectId, {
    release_id: release.id,
    service: "checkout-api",
    status: "degraded",
    summary: "Elevated latency after release; error rate remains stable.",
    observed_at: "2026-12-01T10:30:00.000Z",
  });
  assert.equal(evidence.release_id, release.id);
  assert.equal(evidence.status, "degraded");

  assert.equal((await listReleaseEvidence(orgId, projectId)).length, 1);
  assert.equal((await listHealthEvidence(orgId, projectId)).length, 1);
  assert.equal((await listReleaseEvidence(orgId, otherProjectId)).length, 0);
  await assert.rejects(
    recordHealthEvidence(user, projectId, {
      release_id: (
        await recordReleaseEvidence(user, otherProjectId, {
          version: "v-other",
          environment: "staging",
          status: "succeeded",
          released_at: "2026-12-01T10:00:00.000Z",
        })
      ).id,
      service: "checkout-api",
      status: "healthy",
      summary: "Cross-project links must fail.",
      observed_at: "2026-12-01T10:30:00.000Z",
    }),
    /not found in this project/,
  );

  const audits = await pool.query<{ action: string; count: string }>(
    `SELECT action, count(*)::text AS count FROM audit_log
     WHERE org_id = $1 AND action IN ('lifecycle.release_evidence.record', 'lifecycle.health_evidence.record')
     GROUP BY action ORDER BY action`,
    [orgId],
  );
  assert.deepEqual(audits.rows, [
    { action: "lifecycle.health_evidence.record", count: "1" },
    { action: "lifecycle.release_evidence.record", count: "2" },
  ]);
});

test("contributors cannot write release evidence under the project push-role policy", async () => {
  const contributor: AuthenticatedUser = { ...user, role: "contributor" };
  await assert.rejects(
    recordReleaseEvidence(contributor, projectId, {
      version: "v-denied",
      environment: "production",
      status: "succeeded",
      released_at: "2026-12-01T10:00:00.000Z",
    }),
    /not allowed to push/,
  );
});
