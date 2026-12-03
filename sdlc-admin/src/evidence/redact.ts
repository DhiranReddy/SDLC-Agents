import { scanText } from "../secretscan.js";
import { sanitizeSandboxText } from "../runs/workspace.js";

const secretKey = /(?:password|passwd|secret|token|authorization|cookie|api[_-]?key|credential|private[_-]?key)/i;
const hidden = "[REDACTED]";

export function safeText(text: string, limit = 4000): string {
  if (scanText(text).length) return hidden;
  return sanitizeSandboxText(text)
    .replace(/\b(?:set-cookie|cookie)\s*[:=]\s*[^\r\n]*/gi, "Cookie: [REDACTED]")
    .replace(/\b(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/([?&](?:access_token|token|api[_-]?key|secret|password|signature|sig|x-amz-signature)=)[^&#\s]*/gi, "$1[REDACTED]")
    .slice(0, limit);
}

export function redactValue(value: unknown, depth = 0, state: { truncated: boolean; maxString?: number } = { truncated: false }): unknown {
  if (depth > 20) { state.truncated = true; return "[TRUNCATED]"; }
  if (typeof value === "string") {
    const limit = state.maxString ?? 16_000;
    if (value.length > limit) state.truncated = true;
    return safeText(value, limit);
  }
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (Array.isArray(value)) {
    if (value.length > 1000) state.truncated = true;
    return value.slice(0, 1000).map((item) => redactValue(item, depth + 1, state));
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length > 1000 || entries.some(([key]) => key.length > 200)) state.truncated = true;
    return Object.fromEntries(entries.slice(0, 1000).map(([key, item]) =>
      [safeText(key, 200), secretKey.test(key) ? hidden : redactValue(item, depth + 1, state)]));
  }
  return null;
}
