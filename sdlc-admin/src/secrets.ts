import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { settings } from "./config.js";
import { fetchKeyVaultSecret } from "./keyvault.js";

const LEGACY_VERSION = "v1";
const VERSION = "v2";
const ALGORITHM = "aes-256-gcm";

export class SecretKeyError extends Error {
  readonly statusCode = 503;
}

// The current key may come from Azure Key Vault (managed identity); it then replaces security.encryption_key.
if (settings.SECURITY_ENCRYPTION_KEY_VAULT_SECRET_URI) {
  settings.SECURITY_ENCRYPTION_KEY = await fetchKeyVaultSecret(settings.SECURITY_ENCRYPTION_KEY_VAULT_SECRET_URI);
}

interface RingKey {
  id: string;
  key: Buffer;
}

export interface KeyRing {
  /** Encrypts new secrets. */
  current: RingKey;
  /** Current key first, then previous keys; all of them can decrypt. */
  all: RingKey[];
}

function loadKey(base64Key: string | undefined, name = "security.encryption_key"): Buffer {
  if (!base64Key) {
    throw new SecretKeyError(`${name} is not set in config/config.yaml`);
  }
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) {
    throw new SecretKeyError(`${name} must be 32 random bytes encoded as base64`);
  }
  return key;
}

/** Short fingerprint stored with each ciphertext so decryption can pick the right key; reveals nothing about the key. */
export function keyId(key: Buffer): string {
  return createHash("sha256").update("sdlc-agent-key-id:").update(key).digest("hex").slice(0, 8);
}

export function keyRing(
  currentKey = settings.SECURITY_ENCRYPTION_KEY,
  previousKeys: string[] = settings.SECURITY_PREVIOUS_ENCRYPTION_KEYS,
): KeyRing {
  const current = loadKey(currentKey);
  const all = [current, ...previousKeys.filter(Boolean).map((key) => loadKey(key, "security.previous_encryption_keys entry"))]
    .map((key) => ({ id: keyId(key), key }));
  return { current: all[0], all: all.filter((entry, index) => all.findIndex((other) => other.id === entry.id) === index) };
}

function open(key: Buffer, iv: string, tag: string, ciphertext: string): string {
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, "base64"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
}

// Output format: v2:<key id>:<iv>:<auth tag>:<ciphertext>, binary parts base64. Older v1 values have no key id.
export function encryptSecret(plaintext: string, base64Key = settings.SECURITY_ENCRYPTION_KEY, previousKeys = settings.SECURITY_PREVIOUS_ENCRYPTION_KEYS): string {
  const { current } = keyRing(base64Key, previousKeys);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, current.key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, current.id, iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptSecret(payload: string, base64Key = settings.SECURITY_ENCRYPTION_KEY, previousKeys = settings.SECURITY_PREVIOUS_ENCRYPTION_KEYS): string {
  const ring = keyRing(base64Key, previousKeys);
  const parts = payload.split(":");
  if (parts[0] === VERSION && parts.length === 5 && parts[2] && parts[3]) {
    const [, id, iv, tag, ciphertext] = parts;
    const entry = ring.all.find((candidate) => candidate.id === id);
    if (!entry) throw new SecretKeyError(`Secret was encrypted with an unknown key (id ${id}); add that key to security.previous_encryption_keys`);
    return open(entry.key, iv, tag, ciphertext);
  }
  if (parts[0] === LEGACY_VERSION && parts.length === 4 && parts[1] && parts[2]) {
    const [, iv, tag, ciphertext] = parts;
    let lastError: unknown;
    for (const entry of ring.all) {
      try {
        return open(entry.key, iv, tag, ciphertext);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("cannot decrypt secret");
  }
  throw new Error("unsupported encrypted secret format");
}

/** True when the value is not yet encrypted with the current key (legacy format or a previous key). */
export function needsReencryption(payload: string, base64Key = settings.SECURITY_ENCRYPTION_KEY, previousKeys = settings.SECURITY_PREVIOUS_ENCRYPTION_KEYS): boolean {
  const parts = payload.split(":");
  return parts[0] !== VERSION || parts[1] !== keyRing(base64Key, previousKeys).current.id;
}
