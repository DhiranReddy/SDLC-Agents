import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { cloneUrl, normalizePrivateKey, verifyWebhookSignature } from "./github.js";

const secret = "local-test-secret";
const body = Buffer.from('{"action":"deleted"}');
const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

test("webhook signature verifies only the exact body and secret", () => {
  assert.equal(verifyWebhookSignature(secret, body, signature), true);
  assert.equal(verifyWebhookSignature("other-secret", body, signature), false);
  assert.equal(verifyWebhookSignature(secret, Buffer.from("{}"), signature), false);
});

test("webhook signature rejects malformed headers", () => {
  for (const header of [undefined, "", "sha1=deadbeef", "sha256=not-hex", "sha256="]) {
    assert.equal(verifyWebhookSignature(secret, body, header), false);
  }
});

test("PEM normalization expands escaped newlines and preserves real ones", () => {
  const escaped = "-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----";
  assert.equal(normalizePrivateKey(escaped).split("\n").length, 3);
  assert.equal(normalizePrivateKey("line1\nline2\\nstill-line2"), "line1\nline2\\nstill-line2");
});

test("clone URL uses the GitHub App installation-token format", () => {
  assert.equal(cloneUrl("acme", "payments", "ghs_example"), "https://x-access-token:ghs_example@github.com/acme/payments.git");
});
