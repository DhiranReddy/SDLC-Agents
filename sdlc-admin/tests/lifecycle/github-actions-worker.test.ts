import assert from "node:assert/strict";
import test from "node:test";
import { dispatchGitHubActionsWorker, type GitHubActionsWorkerOptions } from "../../src/lifecycle/github-actions-worker.js";
import type { FetchLike } from "../../src/http.js";

const options: GitHubActionsWorkerOptions = {
  token: "test-token",
  repository: "owner/repository",
  workflow: "sdlc-worker.yml",
  ref: "main",
};

test("dispatches the specific queued job to the configured Actions workflow", async () => {
  let request: { url: string; init?: RequestInit } | undefined;
  const fetchImpl: FetchLike = async (url, init) => {
    request = { url, init };
    return new Response(null, { status: 204 });
  };
  await dispatchGitHubActionsWorker(42, { ...options, fetchImpl });
  assert.equal(request?.url, "https://api.github.com/repos/owner/repository/actions/workflows/sdlc-worker.yml/dispatches");
  assert.equal(request?.init?.method, "POST");
  assert.equal((request?.init?.headers as Record<string, string>).Authorization, "Bearer test-token");
  assert.deepEqual(JSON.parse(String(request?.init?.body)), { ref: "main", inputs: { job_id: "42" } });
});

test("rejects malformed configuration and reports workflow dispatch failures", async () => {
  await assert.rejects(dispatchGitHubActionsWorker(42, { ...options, repository: "not-valid" }), /owner\/repository/);
  const fetchImpl: FetchLike = async () =>
    new Response(JSON.stringify({ message: "workflow not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(dispatchGitHubActionsWorker(42, { ...options, fetchImpl }), /not found/);
});
