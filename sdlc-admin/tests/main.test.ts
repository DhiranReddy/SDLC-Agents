import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/main.js";

test("API documents the full flow and rejects unauthenticated or invalid requests before doing any work", async () => {
  const app = buildApp();
  try {
    const docsPage = await app.inject({ method: "GET", url: "/docs/" });
    assert.equal(docsPage.statusCode, 200);
    assert.match(docsPage.headers["content-type"] ?? "", /text\/html/);
    const docsAsset = await app.inject({ method: "GET", url: "/docs/static/swagger-ui.css" });
    assert.equal(docsAsset.statusCode, 200);
    assert.match(docsAsset.headers["content-type"] ?? "", /text\/css/);
    const docs = await app.inject({ method: "GET", url: "/docs/json" });
    assert.equal(docs.statusCode, 200);
    const paths = Object.keys((docs.json() as { paths: Record<string, unknown> }).paths);
    for (const expected of [
      "/auth/google/login", "/auth/github/login", "/auth/signup", "/auth/login", "/auth/providers", "/auth/refresh", "/auth/me",
      "/auth/verify-email", "/auth/verify-email/resend", "/auth/password/forgot", "/auth/password/reset", "/auth/password/change",
      "/connections/{provider}/authorize", "/connections/{provider}/repositories", "/connections/{provider}/branches",
      "/connections/github-app",
      "/user-project-onboarding", "/list-onboarded-projects", "/project-ticket-integration", "/ticket-details",
      "/chat/sessions", "/chat/sessions/{session_id}/messages", "/chat/sessions/{session_id}/messages/stream",
      "/chat/sessions/{session_id}/attachments", "/chat/attachments/{attachment_id}",
      "/chat/sessions/{session_id}/plans/{message_id}/decision", "/chat/options",
      "/runs/{run_id}/pull-request", "/runs/{run_id}/events/stream", "/runs/{run_id}/retry", "/notification-channels",
      "/runs/{run_id}/diff", "/recovery/runs", "/runs/{run_id}/recovery", "/runs/{run_id}/recover",
      "/team/members", "/team/members/{user_id}", "/team/invites", "/team/invites/lookup", "/team/invites/accept",
      "/team/invites/{invite_id}", "/team/audit",
      "/usage/summary", "/usage/budget",
      "/mcp-servers", "/mcp-servers/{server_id}", "/mcp-servers/{server_id}/test",
      "/webhooks/github", "/webhooks/azure-devops", "/mcp",
      "/webhooks/azure-boards", "/webhooks/jira", "/projects/{project_id}/ticket-automation",
      "/ticket-automation/proposals", "/ticket-automation/proposals/{proposal_id}/approve", "/ticket-automation/proposals/{proposal_id}/reject",
      "/projects/{project_id}/delivery-config", "/projects/{project_id}/delivery-actions",
      "/projects/{project_id}/delivery-actions/{action_id}/approve", "/projects/{project_id}/delivery-actions/{action_id}/refresh",
      "/runs/{run_id}/readiness", "/runs/{run_id}/readiness/refresh",
      "/projects/{project_id}/release-bundles", "/projects/{project_id}/release-bundles/{bundle_id}/publish",
      "/projects/{project_id}/delivery-analytics", "/webhooks/monitoring/{project_id}",
      "/runs/{run_id}/preview", "/runs/{run_id}/preview/{preview_id}/stop",
      "/runs/{run_id}/preview/{preview_id}/link", "/runs/{run_id}/preview/{preview_id}/verify",
      "/runs/{run_id}/evidence", "/runs/{run_id}/evidence/artifacts/{artifact_id}", "/runs/{run_id}/intelligence",
    ]) {
      assert.ok(paths.includes(expected), `missing ${expected}`);
    }

    const anonymousMcp = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    assert.equal(anonymousMcp.statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: "/mcp" })).statusCode, 405);

    const anonymous = await app.inject({ method: "GET", url: "/list-onboarded-projects" });
    assert.equal(anonymous.statusCode, 401);
    for (const url of ["/connections/github-app", "/ticket-automation/proposals", "/recovery/runs",
      "/projects/00000000-0000-4000-8000-000000000001/release-bundles",
      "/projects/00000000-0000-4000-8000-000000000001/delivery-analytics",
      "/runs/00000000-0000-4000-8000-000000000001/readiness",
      "/runs/00000000-0000-4000-8000-000000000001/preview",
      "/runs/00000000-0000-4000-8000-000000000001/evidence",
      "/runs/00000000-0000-4000-8000-000000000001/intelligence?query=profile"]) {
      assert.equal((await app.inject({ method: "GET", url })).statusCode, 401, `${url} must require authentication`);
    }
    const anonymousRunStream = await app.inject({ method: "GET", url: "/runs/00000000-0000-4000-8000-000000000001/events/stream" });
    assert.equal(anonymousRunStream.statusCode, 401);
    const forged = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: "Bearer not-a-token" } });
    assert.equal(forged.statusCode, 401);
    const invalid = await app.inject({ method: "POST", url: "/user-project-onboarding", payload: { project_name: "", provider: "gitlab" } });
    assert.equal(invalid.statusCode, 422);
  } finally {
    await app.close();
  }
});
