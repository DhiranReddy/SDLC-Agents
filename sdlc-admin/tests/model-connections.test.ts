import assert from "node:assert/strict";
import test from "node:test";
import { listAnthropicModels } from "../src/model-connections.js";

test("Anthropic model discovery follows pagination and returns unique active model ids", async () => {
  const requests: Array<{ url: URL; apiKey: string | null }> = [];
  const fetch = async (input: string, init?: RequestInit) => {
    requests.push({ url: new URL(input), apiKey: new Headers(init?.headers).get("x-api-key") });
    const page =
      requests.length === 1
        ? { data: [{ id: "claude-sonnet-5" }], has_more: true, last_id: "claude-sonnet-5" }
        : { data: [{ id: "claude-opus-5" }, { id: "claude-sonnet-5" }], has_more: false, last_id: null };
    return new Response(JSON.stringify(page), { headers: { "content-type": "application/json" } });
  };

  assert.deepEqual(await listAnthropicModels("test-key", fetch), ["claude-sonnet-5", "claude-opus-5"]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url.searchParams.get("lifecycle"), "active");
  assert.equal(requests[1].url.searchParams.get("after_id"), "claude-sonnet-5");
  assert.ok(requests.every(({ apiKey }) => apiKey === "test-key"));
});

test("Anthropic model discovery rejects malformed catalogs", async () => {
  const fetch = async () =>
    new Response(JSON.stringify({ data: "not-an-array" }), {
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(listAnthropicModels("test-key", fetch), /invalid model catalog/);
});
