import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { pool } from "../../src/db.js";
import {
  approveDeliveryAction,
  cancelDeliveryRequest,
  getDeliveryConfig,
  listDeliveryActions,
  refreshDeliveryAction,
  requestDeliveryAction,
  saveDeliveryConfig,
} from "../../src/lifecycle/delivery.js";
import type { AuthenticatedUser } from "../../src/models.js";

const sha = "1".repeat(40);
const originalFetch = globalThis.fetch;
let fixture: SeedResult;
let user: AuthenticatedUser;
let dispatches = 0;
let uncertain = false;
let rejected = false;
let currentId = "";
let changedIdentity = false;
let reachable = true;
let refreshDuringDispatch = false;
const mock = async (url: string, init?: RequestInit): Promise<Response> => {
  if (url.includes("/dispatches")) {
    dispatches++;
    if (rejected) return Response.json({ message: "Actions write permission is missing" }, { status: 403 });
    const body = JSON.parse(String(init?.body)) as { inputs: { sdlc_action_id: string; sdlc_commit_sha: string }; ref: string };
    assert.equal(body.inputs.sdlc_commit_sha, sha);
    assert.equal(body.ref, "main");
    currentId = body.inputs.sdlc_action_id;
    if (refreshDuringDispatch) {
      assert.equal((await refreshDeliveryAction(user, fixture.project_id, currentId, mock)).status, "completed");
    }
    return uncertain ? new Response(null, { status: 204 }) : Response.json({ workflow_run_id: 9001 });
  }
  if (url.includes("/actions/runs/9001"))
    return Response.json({
      id: 9001,
      workflow_id: 24,
      event: "workflow_dispatch",
      head_sha: sha,
      display_title: changedIdentity ? "An unrelated deployment" : `SDLC ${currentId}`,
      status: "completed",
      conclusion: "success",
    });
  if (url.includes("/actions/workflows/24/runs?"))
    return Response.json({
      workflow_runs: [
        {
          id: 9001,
          workflow_id: 24,
          event: "workflow_dispatch",
          display_title: `SDLC ${currentId}`,
          head_sha: sha,
          status: "completed",
          conclusion: "success",
        },
      ],
    });
  if (url.includes("/actions/workflows/")) return Response.json({ id: 24, state: "active" });
  if (url.includes("/branches/main")) return Response.json({ commit: { sha } });
  if (url.includes("/compare/")) return Response.json({ status: reachable ? "identical" : "diverged" });
  throw new Error(`Unexpected external request: ${new URL(url).pathname}`);
};

before(async () => {
  fixture = await seedE2E({ E2E_EMAIL: `delivery-${randomUUID()}@example.test`, E2E_PROJECT: "Delivery workflow tests" });
  user = { id: fixture.user_id, org_id: fixture.org_id, email: fixture.email, name: null, role: "super_admin", session_id: randomUUID() };
  globalThis.fetch = async () => {
    throw new Error("Delivery tests must never contact live providers");
  };
  await saveDeliveryConfig(user, fixture.project_id, { workflow: "delivery.yml", environments: ["staging"] }, mock);
});
after(async () => {
  globalThis.fetch = originalFetch;
  if (fixture) {
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  await pool.end();
});

test("deploy, rollback and health workflows need approval and concurrent approvals dispatch only once", async () => {
  for (const operation of ["deploy", "rollback", "health_check"] as const) {
    const prior = dispatches;
    const pending = await requestDeliveryAction(user, fixture.project_id, { operation, environment: "staging", version: "v1", commit_sha: sha }, mock);
    assert.equal(pending.status, "pending");
    assert.equal(dispatches, prior);
    await assert.rejects(approveDeliveryAction(user, fixture.project_id, pending.id, false, mock), /Explicit approval/);
    await assert.rejects(approveDeliveryAction({ ...user, role: "developer" }, fixture.project_id, pending.id, true, mock), /Super admin/);
    const approvals = await Promise.allSettled([
      approveDeliveryAction(user, fixture.project_id, pending.id, true, mock),
      approveDeliveryAction(user, fixture.project_id, pending.id, true, mock),
    ]);
    assert.equal(approvals.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(dispatches, prior + 1);
    const complete = await refreshDeliveryAction(user, fixture.project_id, pending.id, mock);
    assert.equal(complete.status, "completed");
    assert.equal(complete.conclusion, "success");
    assert.equal(complete.provider_url, "https://github.com/e2e-org/e2e-repo/actions/runs/9001");
    await assert.rejects(approveDeliveryAction(user, fixture.project_id, pending.id, true, mock), /already approved/);
    assert.equal(dispatches, prior + 1);
  }
});

test("uncertain dispatches block duplicate work and reconcile only a correlated provider run", async () => {
  const pending = await requestDeliveryAction(user, fixture.project_id, { operation: "deploy", environment: "staging", version: "v2", commit_sha: sha }, mock);
  uncertain = true;
  await assert.rejects(approveDeliveryAction(user, fixture.project_id, pending.id, true, mock), /did not return a workflow run ID/);
  uncertain = false;
  const records = await listDeliveryActions(user.org_id, fixture.project_id);
  assert.equal(records.find((item) => item.id === pending.id)?.status, "unknown");
  const other = await requestDeliveryAction(user, fixture.project_id, { operation: "rollback", environment: "staging", version: "v1", commit_sha: sha }, mock);
  const before = dispatches;
  await assert.rejects(approveDeliveryAction(user, fixture.project_id, other.id, true, mock), /uncertain delivery/);
  changedIdentity = true;
  await assert.rejects(refreshDeliveryAction(user, fixture.project_id, pending.id, mock), /identity does not match/);
  changedIdentity = false;
  assert.equal((await refreshDeliveryAction(user, fixture.project_id, pending.id, mock)).status, "completed");
  assert.equal(dispatches, before);
  await cancelDeliveryRequest(user, fixture.project_id, other.id);
});

test("configuration changes, unmerged commits, disallowed environments and tenant/role violations fail closed", async () => {
  const input = { operation: "deploy" as const, environment: "staging", version: "v3", commit_sha: sha };
  await assert.rejects(requestDeliveryAction({ ...user, role: "contributor" }, fixture.project_id, input, mock), /push permission/);
  await assert.rejects(getDeliveryConfig(randomUUID(), fixture.project_id), /Project not found/);
  await assert.rejects(requestDeliveryAction(user, fixture.project_id, { ...input, environment: "production" }, mock), /not allowed/);
  reachable = false;
  await assert.rejects(requestDeliveryAction(user, fixture.project_id, input, mock), /base-branch history/);
  reachable = true;
  const pending = await requestDeliveryAction(user, fixture.project_id, input, mock);
  await saveDeliveryConfig(user, fixture.project_id, { workflow: "delivery.yml", environments: ["staging"] }, mock);
  const prior = dispatches;
  await assert.rejects(approveDeliveryAction(user, fixture.project_id, pending.id, true, mock), /configuration or workflow branch changed/);
  assert.equal(dispatches, prior);
  assert.equal((await cancelDeliveryRequest(user, fixture.project_id, pending.id)).status, "cancelled");
});

test("definitive provider rejection is visible and does not leave an uncertain environment lock", async () => {
  const pending = await requestDeliveryAction(user, fixture.project_id, { operation: "deploy", environment: "staging", version: "v4", commit_sha: sha }, mock);
  rejected = true;
  await assert.rejects(approveDeliveryAction(user, fixture.project_id, pending.id, true, mock), /denied access/);
  rejected = false;
  const saved = (await listDeliveryActions(user.org_id, fixture.project_id)).find((item) => item.id === pending.id);
  assert.equal(saved?.status, "cancelled");
  assert.equal(saved?.conclusion, "dispatch_rejected");
  const retry = await requestDeliveryAction(user, fixture.project_id, { operation: "deploy", environment: "staging", version: "v4", commit_sha: sha }, mock);
  await approveDeliveryAction(user, fixture.project_id, retry.id, true, mock);
  assert.equal((await refreshDeliveryAction(user, fixture.project_id, retry.id, mock)).status, "completed");
});

test("a refresh completing during dispatch is not overwritten by the delayed dispatch response", async () => {
  const pending = await requestDeliveryAction(user, fixture.project_id, { operation: "deploy", environment: "staging", version: "v5", commit_sha: sha }, mock);
  refreshDuringDispatch = true;
  try {
    const saved = await approveDeliveryAction(user, fixture.project_id, pending.id, true, mock);
    assert.equal(saved.status, "completed");
    assert.equal(saved.conclusion, "success");
    assert.equal(saved.provider_run_id, "9001");
  } finally {
    refreshDuringDispatch = false;
  }
});
