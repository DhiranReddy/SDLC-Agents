import { AppError } from "./errors.js";
import { currentLogger } from "./observability/logger.js";
import { safeUrl } from "./observability/redact.js";
import { withSpan } from "./observability/tracing.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  /** JSON body; use `form` for application/x-www-form-urlencoded. */
  json?: unknown;
  /** Override the JSON content type for APIs such as Azure DevOps' JSON Patch endpoints. */
  contentType?: string;
  form?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

/**
 * Calls an external API and maps failures to AppError. `service` names the system in messages
 * (e.g. "GitHub"); `action` describes what was attempted (e.g. "read issue BUG-1").
 */
export async function requestJson<T>(service: string, action: string, url: string, options: RequestOptions = {}): Promise<T> {
  const response = await send(service, url, options);
  if (response.status === 204) return undefined as T;
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("json")) {
    // Azure DevOps answers an invalid token with HTTP 203 and an HTML sign-in page.
    throw new AppError(401, `${service} rejected the credentials while trying to ${action}; reconnect the account`);
  }
  return (await response.json()) as T;
}

export async function send(service: string, url: string, options: RequestOptions = {}): Promise<Response> {
  return withSpan(`provider ${service}`, { "server.address": URL.canParse(url) ? new URL(url).hostname : undefined }, () => sendRequest(service, url, options));
}

async function sendRequest(service: string, url: string, options: RequestOptions): Promise<Response> {
  const started = Date.now();
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "sdlc-agent", ...options.headers };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers["Content-Type"] = options.contentType ?? "application/json";
    body = JSON.stringify(options.json);
  } else if (options.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(options.form).toString();
  }
  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(url, {
      method: options.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body,
      redirect: "follow",
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
  } catch (error) {
    const failure = new AppError(502, `Could not reach ${service}: ${error instanceof Error ? error.message : String(error)}`, {
      code: "UPSTREAM_UNREACHABLE", retryable: true, cause: error,
    });
    currentLogger().warn({ event: "provider.request.failed", provider: service, url: safeUrl(url), duration_ms: Date.now() - started, error_code: failure.code, retryable: true, err: failure }, "Provider could not be reached");
    throw failure;
  }
  const fields = { event: "provider.response", provider: service, url: safeUrl(url), upstream_status: response.status, duration_ms: Date.now() - started };
  if (response.ok && response.status !== 203) {
    currentLogger().info(fields, "Provider returned a successful HTTP response");
    return response;
  }
  currentLogger().warn({ ...fields, error_code: response.status === 401 || response.status === 203 ? "UPSTREAM_AUTH_FAILED" : "UPSTREAM_REQUEST_FAILED", retryable: response.status === 429 || response.status >= 500 }, "Provider rejected the HTTP request");
  const detail = await errorDetail(response);
  if (response.status === 401 || response.status === 203) {
    throw new AppError(401, `${service} rejected the credentials (HTTP ${response.status}); reconnect the account${detail}`);
  }
  if (response.status === 403) throw new AppError(403, `${service} denied access (HTTP 403)${detail}`);
  if (response.status === 404) throw new AppError(404, `${service}: not found, or the account cannot see it (HTTP 404)`);
  if (response.status === 409 || response.status === 422) {
    throw new AppError(409, `${service} refused the request (HTTP ${response.status})${detail}`);
  }
  throw new AppError(502, `${service} API error (HTTP ${response.status})${detail}`);
}

async function errorDetail(response: Response): Promise<string> {
  try {
    const text = (await response.text()).slice(0, 2000);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const message = parsed.message ?? parsed.error_description ?? parsed.error ?? (parsed.errorMessages as unknown[] | undefined)?.[0];
    return typeof message === "string" ? `: ${message.slice(0, 300)}` : "";
  } catch {
    return "";
  }
}
