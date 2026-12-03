import assert from "node:assert/strict";
import test from "node:test";
import type { FetchLike } from "../../src/http.js";
import { createScmClient } from "../../src/scm/client.js";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

test("GitHub review feedback reads submitted summaries and inline comments", async () => {
  const calls: Array<{ url: string; authorization: string | undefined }> = [];
  const fetchImpl: FetchLike = async (input, init) => {
    calls.push({ url: input, authorization: (init?.headers as Record<string, string>).Authorization });
    return input.includes("/reviews?")
      ? json([{ user: { login: "reviewer" }, body: "Please add a regression test", submitted_at: "2026-11-30T12:00:00Z" }])
      : json([{ user: { login: "reviewer" }, body: "Handle null here", path: "src/app.ts", line: 42, created_at: "2026-11-30T12:01:00Z" }]);
  };
  const client = createScmClient(
    {
      provider: "github",
      url: "https://github.com/acme/widget",
      host: "github.com",
      owner: "acme",
      azure_project: null,
      name: "widget",
    },
    "oauth-token",
    fetchImpl,
  );

  const feedback = await client.getPullRequestFeedback(12);
  assert.equal(feedback.length, 2);
  assert.equal(feedback[0].kind, "review");
  assert.equal(feedback[1].path, "src/app.ts");
  assert.equal(feedback[1].line, 42);
  assert.ok(calls.every((call) => call.authorization === "Bearer oauth-token"));
  assert.ok(calls.every((call) => call.url.includes("/pulls/12/")));
});

test("Azure Repos review feedback flattens thread comments and excludes system notes", async () => {
  let calledUrl = "";
  const client = createScmClient(
    {
      provider: "azure_devops",
      url: "https://dev.azure.com/contoso/project/_git/widget",
      host: "dev.azure.com",
      owner: "contoso",
      azure_project: "project",
      name: "widget",
    },
    "oauth-token",
    async (input) => {
      calledUrl = input;
      return json({
        value: [
          {
            threadContext: { filePath: "/src/app.ts", rightFileStart: { line: 9 } },
            comments: [
              { content: "Check for null", author: { displayName: "reviewer" }, commentType: "text", publishedDate: "2026-11-30T12:00:00Z" },
              { content: "system bookkeeping", commentType: "system" },
            ],
          },
        ],
      });
    },
  );

  const feedback = await client.getPullRequestFeedback(34);
  assert.equal(feedback.length, 1);
  assert.equal(feedback[0].body, "Check for null");
  assert.equal(feedback[0].path, "/src/app.ts");
  assert.equal(feedback[0].line, 9);
  assert.match(calledUrl, /pullrequests\/34\/threads/);
  assert.match(calledUrl, /api-version=7.1/);
});
