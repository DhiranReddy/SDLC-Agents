import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { settings } from "./config.js";

const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";

export class SecretKeyError extends Error {
  readonly statusCode = 503;
}

function loadKey(base64Key: string | undefined): Buffer {
  if (!base64Key) {
    throw new SecretKeyError("security.encryption_key is not set in config/config.yaml");
  }
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) {
    throw new SecretKeyError("security.encryption_key must be 32 random bytes encoded as base64");
  }
  return key;
}

// Output format: v1:<iv>:<auth tag>:<ciphertext>, each part base64.
export function encryptSecret(plaintext: string, base64Key = settings.SECURITY_ENCRYPTION_KEY): string {
  const key = loadKey(base64Key);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptSecret(payload: string, base64Key = settings.SECURITY_ENCRYPTION_KEY): string {
  const key = loadKey(base64Key);
  const [version, iv, tag, ciphertext] = payload.split(":");
  if (version !== VERSION || !iv || !tag || ciphertext === undefined) {
    throw new Error("unsupported encrypted secret format");
  }
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
}
