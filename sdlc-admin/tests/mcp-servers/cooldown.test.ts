import assert from "node:assert/strict";
import { test } from "node:test";
import { COOLDOWN_BASE_MS, COOLDOWN_MAX_MS, ConnectCooldown } from "../../src/mcp-servers/cooldown.js";

test("a failed server is skipped until its wait passes, and the wait doubles up to the cap", () => {
  let now = 0;
  const cooldown = new ConnectCooldown(() => now);
  assert.equal(cooldown.blocked("a"), null);

  cooldown.failed("a", "timed out");
  assert.equal(cooldown.blocked("a")?.error, "timed out");
  now = COOLDOWN_BASE_MS;
  assert.equal(cooldown.blocked("a"), null);

  cooldown.failed("a", "timed out");
  assert.equal(cooldown.blocked("a")?.retryAt.getTime(), now + 2 * COOLDOWN_BASE_MS);

  for (let i = 0; i < 10; i += 1) cooldown.failed("a", "timed out");
  assert.equal(cooldown.blocked("a")?.retryAt.getTime(), now + COOLDOWN_MAX_MS);
});

test("clearing a server lets it be tried immediately and resets its backoff", () => {
  const now = 0;
  const cooldown = new ConnectCooldown(() => now);
  cooldown.failed("a", "refused");
  cooldown.failed("a", "refused");
  cooldown.clear("a");
  assert.equal(cooldown.blocked("a"), null);
  cooldown.failed("a", "refused");
  assert.equal(cooldown.blocked("a")?.retryAt.getTime(), COOLDOWN_BASE_MS);
  assert.equal(cooldown.blocked("b"), null);
});
