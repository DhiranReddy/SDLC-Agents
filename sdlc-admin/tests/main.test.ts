import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/main.js";

test("API documents the full flow and rejects unauthenticated or invalid requests before doing any work", async () => {
  const app = buildApp();
  try {
    const docs = await app.inject({ method: "GET", url: "/docs/json" });
    assert.equal(docs.statusCode, 200);
    const paths = Object.keys((docs.json() as { paths: Record<string, unknown> }).paths);
    for (const expected of [
      "/auth/google/login", "/auth/github/login", "/auth/signup", "/auth/login", "/auth/providers", "/auth/refresh", "/auth/me",
      "/connections/{provider}/authorize", "/connections/{provider}/repositories", "/connections/{provider}/branches",
      "/user-project-onboarding", "/list-onboarded-projects", "/project-ticket-integration", "/ticket-details",
      "/chat/sessions", "/chat/sessions/{session_id}/messages", "/runs/{run_id}/pull-request", "/notification-channels",
      "/webhooks/github", "/webhooks/azure-devops", "/mcp",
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
    const forged = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: "Bearer not-a-token" } });
    assert.equal(forged.statusCode, 401);
    const invalid = await app.inject({ method: "POST", url: "/user-project-onboarding", payload: { project_name: "", provider: "gitlab" } });
    assert.equal(invalid.statusCode, 422);
  } finally {
    await app.close();
  }
});
