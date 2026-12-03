import { accessToken, API_URL, ApiError } from "./api";
import { safeErrorCode, safeRequestId } from "./error-reference";

type ClientEvent = "browser.error" | "browser.unhandled_rejection" | "browser.boundary";
const references = new WeakMap<object, string>();
const recent = new Map<string, { at: number; reference: string; errorId: string }>();
const attempts: number[] = [];
let reportContext: string | undefined;
const WINDOW_MS = 60_000;
const MAX_REPORTS = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROUTE_SEGMENTS = new Set("login auth callback onboarding invite verify-email forgot-password reset-password chat runs approvals recovery projects lifecycle quality monitoring insights integrations team activity usage workspace settings".split(" "));

function ignored(error: unknown): boolean {
  return (error !== null && typeof error === "object" && "name" in error && error.name === "AbortError") || (error instanceof ApiError && error.status === 401);
}

export function clientErrorReference(error: unknown): string | undefined {
  try {
    if (ignored(error)) return undefined;
    return error instanceof ApiError && error.requestId ? error.requestId : errorId(error);
  } catch {
    return undefined;
  }
}

function errorId(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const existing = references.get(error);
    if (existing) return existing;
  }
  const id = crypto.randomUUID();
  if (typeof error === "object" && error !== null) references.set(error, id);
  return id;
}

/** Free-form messages can contain prompts, tokens or response bodies: never transmit them. */
export function sanitizeClientError(error: unknown): { message: string; stack?: string } {
  const name = error instanceof Error && /^(Error|TypeError|RangeError|ReferenceError|SyntaxError|URIError|EvalError|ApiError)$/.test(error.name) ? error.name : "Error";
  const network = error instanceof TypeError && /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?)$/.test(error.message);
  const message = network ? "Network request failed." : `${name}: Unexpected browser error (details redacted).`;
  // Retain only built-asset locations, never the stack's message, function names, URL or query.
  const frames = error instanceof Error ? (error.stack ?? "").slice(0, 32_000).match(/\/_next\/static\/[A-Za-z0-9_./-]+\.js:\d+:\d+/g) : null;
  return { message, ...(frames?.length ? { stack: frames.slice(0, 30).join("\n").slice(0, 8000) } : {}) };
}

function pathname(): string {
  return (window.location.pathname.split(/[?#]/)[0].split("/").map((part) => !part || ROUTE_SEGMENTS.has(part) ? part : "[redacted]").join("/") || "/").slice(0, 1000);
}

function fingerprint(error: unknown, path: string, message: string): string {
  // Only a bounded hash of private diagnostics is retained, not the original text.
  const value = error instanceof Error ? `${error.message.slice(0, 2000)}\n${(error.stack ?? "").slice(0, 30_000)}` : message;
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return `${path}:${hash >>> 0}`;
}

function warning(): void {
  try {
    console.warn("Client error report could not be delivered.");
  } catch { /* Diagnostics must not depend on a working console. */ }
}

function contextStamp(): string {
  return `${window.localStorage.getItem("sdlc.auth_context") ?? ""}|${window.localStorage.getItem("sdlc.team_change") ?? ""}`;
}

/** Best effort only: no refresh, cookies, retry queue, payload serialization or recursive API client. */
export async function reportClientError(error: unknown, event: ClientEvent): Promise<string | undefined> {
  let reference: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (typeof window === "undefined" || ignored(error)) return undefined;
    const id = errorId(error);
    reference = error instanceof ApiError ? error.requestId ?? id : id;
    const token = accessToken();
    if (!token) return reference;
    const context = contextStamp();
    if (context !== reportContext) {
      recent.clear();
      reportContext = context;
    }
    const diagnostic = sanitizeClientError(error);
    const path = pathname();
    const key = fingerprint(error, path, diagnostic.message);
    const now = Date.now();
    for (const [key, entry] of recent) if (now - entry.at >= WINDOW_MS) recent.delete(key);
    while (attempts.length && now - attempts[0] >= WINDOW_MS) attempts.shift();
    const duplicate = recent.get(key);
    if (duplicate) {
      if (typeof error === "object" && error !== null) references.set(error, duplicate.errorId);
      return duplicate.reference;
    }
    if (attempts.length >= MAX_REPORTS) return reference;
    attempts.push(now);
    recent.set(key, { at: now, reference, errorId: id });
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), 5000);
    const response = await fetch(`${API_URL}/client-errors`, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        error_id: id, event, ...diagnostic, path,
        ...(error instanceof ApiError ? { request_id: safeRequestId(error.requestId), error_code: safeErrorCode(error.code) } : {}),
      }),
    });
    if (response.status !== 202) throw new Error("Report rejected");
    const result: unknown = await response.json();
    // A changed session must not publish the previous session's response into the UI.
    if (accessToken() !== token || contextStamp() !== context) return reference;
    if (result && typeof result === "object" && "error_id" in result && typeof result.error_id === "string" && UUID.test(result.error_id)) {
      const accepted = error instanceof ApiError && error.requestId ? error.requestId : result.error_id;
      recent.set(key, { at: now, reference: accepted, errorId: result.error_id });
      if (typeof error === "object" && error !== null) references.set(error, result.error_id);
      return accepted;
    }
    warning();
  } catch {
    warning();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return reference;
}

export function listenForClientErrors(): () => void {
  const onError = (event: ErrorEvent) => { void reportClientError(event.error ?? event.message, "browser.error"); };
  const onRejection = (event: PromiseRejectionEvent) => { void reportClientError(event.reason, "browser.unhandled_rejection"); };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
