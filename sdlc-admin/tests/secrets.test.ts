import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import test from "node:test";
import { fetchKeyVaultSecret } from "../src/keyvault.js";
import { decryptSecret, encryptSecret, keyId, needsReencryption, SecretKeyError } from "../src/secrets.js";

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
  parts[parts.length - 1] = Buffer.from("tampered").toString("base64");
  assert.throws(() => decryptSecret(parts.join(":"), key));
  assert.throws(() => decryptSecret(sealed, randomBytes(32).toString("base64")));
});

test("missing or malformed keys are refused", () => {
  assert.throws(() => encryptSecret("token", ""), SecretKeyError);
  assert.throws(() => encryptSecret("token", Buffer.alloc(16).toString("base64")), SecretKeyError);
});

// The format written before the key ring existed: v1:<iv>:<tag>:<ciphertext>.
function legacyEncrypt(plaintext: string, base64Key: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(base64Key, "base64"), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(":");
}

test("key ring: after rotation, old v1 and v2 values decrypt with the previous key and new values use the current key", () => {
  const oldKey = key;
  const newKey = randomBytes(32).toString("base64");
  const legacy = legacyEncrypt("legacy-token", oldKey);
  const beforeRotation = encryptSecret("v2-token", oldKey, []);
  assert.equal(decryptSecret(legacy, oldKey, []), "legacy-token");

  const fresh = encryptSecret("new-token", newKey, [oldKey]);
  assert.equal(fresh.split(":")[1], keyId(Buffer.from(newKey, "base64")));
  assert.equal(decryptSecret(legacy, newKey, [oldKey]), "legacy-token");
  assert.equal(decryptSecret(beforeRotation, newKey, [oldKey]), "v2-token");
  assert.equal(decryptSecret(fresh, newKey, [oldKey]), "new-token");

  assert.ok(needsReencryption(legacy, newKey, [oldKey]));
  assert.ok(needsReencryption(beforeRotation, newKey, [oldKey]));
  assert.ok(!needsReencryption(fresh, newKey, [oldKey]));

  // Dropping the old key too early is reported clearly rather than as a crypto error.
  assert.throws(() => decryptSecret(beforeRotation, newKey, []), /unknown key .*previous_encryption_keys/);
  assert.throws(() => decryptSecret(legacy, newKey, []));
});

test("Key Vault: the key is read with an App Service managed identity token", async () => {
  const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
  const fetchImpl = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers });
    return Response.json(calls.length === 1 ? { access_token: "mi-token" } : { value: `${key}\n` });
  };
  const env = { IDENTITY_ENDPOINT: "http://localhost:4141/msi/token", IDENTITY_HEADER: "h" };
  assert.equal(await fetchKeyVaultSecret("https://kv-1.vault.azure.net/secrets/enc-key", fetchImpl, env), key);
  assert.equal(calls[0].headers?.["X-IDENTITY-HEADER"], "h");
  assert.match(calls[0].url, /resource=https%3A%2F%2Fvault\.azure\.net/);
  assert.equal(calls[1].url, "https://kv-1.vault.azure.net/secrets/enc-key?api-version=7.4");
  assert.equal(calls[1].headers?.Authorization, "Bearer mi-token");
  await assert.rejects(fetchKeyVaultSecret("https://example.com/secrets/x", fetchImpl, env), /must look like/);
});
