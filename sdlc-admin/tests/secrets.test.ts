import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { decryptSecret, encryptSecret, SecretKeyError } from "../src/secrets.js";

const key = randomBytes(32).toString("base64");

test("encrypted tokens round-trip and never contain the plaintext", () => {
  const sealed = encryptSecret("ghp_super_secret_token", key);
  assert.ok(!sealed.includes("ghp_super_secret_token"));
  assert.notEqual(sealed, encryptSecret("ghp_super_secret_token", key));
  assert.equal(decryptSecret(sealed, key), "ghp_super_secret_token");
});

test("tampered ciphertext or a different key cannot decrypt", () => {
  const sealed = encryptSecret("token", key);
  const parts = sealed.split(":");
  parts[3] = Buffer.from("tampered").toString("base64");
  assert.throws(() => decryptSecret(parts.join(":"), key));
  assert.throws(() => decryptSecret(sealed, randomBytes(32).toString("base64")));
});

test("missing or malformed keys are refused", () => {
  assert.throws(() => encryptSecret("token", ""), SecretKeyError);
  assert.throws(() => encryptSecret("token", Buffer.alloc(16).toString("base64")), SecretKeyError);
});
