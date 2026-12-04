const hidden = "[REDACTED]";
const secretKey =
  /password|passwd|secret|authorization|cookie|credential|private.?key|api.?key|(?:access|refresh|id)[_-]?token|oauth[_-]?(?:state|code)$|code[_-]?verifier|client[_-]?assertion|^state$|^token$/i;
const privatePayload = /^(?:body|payload|prompt|messages|content|patch|diff|output|headers|rawBody)$/i;

export function safeUrl(value: string): string {
  const clean = value.split(/[?#]/, 1)[0];
  return clean.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, `$1${hidden}@`)
    .replace(/(https:\/\/api\.telegram\.org\/bot)[^/\s]+/gi, `$1${hidden}`)
    .replace(/(https:\/\/hooks\.slack\.com\/services\/)[^\s]+/gi, `$1${hidden}`)
    .replace(/(\/(?:invites|reset-password|verify-email)\/)[^/\s]+/gi, `$1${hidden}`);
}

export function safeLogText(value: string, limit = 8000): string {
  return value
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, safeUrl)
    .replace(/([?&](?:code|state|access_token|refresh_token|token|sig)=)[^&\s"'<>]*/gi, `$1${hidden}`)
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_.=-]+/gi, `Authorization ${hidden}`)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, hidden)
    .replace(/\b(?:gh[pousr]_|github_pat_|nvapi-|sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{12,}/g, hidden)
    .replace(
      /((?:["']?)(?:password|passwd|secret|client_secret|api[_-]?key|(?:access|refresh|id)[_-]?token|token|code[_-]?verifier|client[_-]?assertion|authorization|cookie)(?:["']?)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      `$1${hidden}`,
    )
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, hidden)
    .slice(0, limit);
}

export function safeLogValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return safeLogText(value);
  if (value === null || typeof value === "number" || typeof value === "boolean" || value === undefined) return value;
  if (depth > 8) return "[TRUNCATED]";
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (value instanceof Error) {
    const code = "code" in value && typeof value.code === "string" ? value.code : undefined;
    return {
      type: value.name === "Error" ? value.constructor.name : value.name,
      message: safeLogText(value.message, 2000),
      stack: value.stack ? safeLogText(value.stack) : undefined,
      code: code ? safeLogText(code, 100) : undefined,
      cause: value.cause ? safeLogValue(value.cause, depth + 1, seen) : undefined,
    };
  }
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => safeLogValue(item, depth + 1, seen));
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    if (privatePayload.test(key) || secretKey.test(key)) output[key] = hidden;
    else if (key === "req" && item && typeof item === "object") {
      const request = item as Record<string, unknown>;
      output[key] = { method: request.method, url: typeof request.url === "string" ? safeUrl(request.url) : undefined };
    } else if (key === "res" && item && typeof item === "object") {
      output[key] = { statusCode: "statusCode" in item ? item.statusCode : undefined };
    } else output[key] = safeLogValue(item, depth + 1, seen);
  }
  return output;
}

export function safeLogRecord(value: Record<string, unknown>): Record<string, unknown> {
  return safeLogValue(value) as Record<string, unknown>;
}
