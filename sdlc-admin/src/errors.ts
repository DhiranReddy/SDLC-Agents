/** Error with an HTTP status; the global error handler returns `message` to the client for 4xx/5xx < 500 codes. */
export class AppError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly action: string;

  constructor(readonly statusCode: number, message: string, options: { code?: string; retryable?: boolean; action?: string; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.code = options.code ?? ({
      400: "INVALID_REQUEST", 401: "AUTH_REQUIRED", 403: "ACCESS_DENIED", 404: "NOT_FOUND",
      409: "CONFLICT", 412: "CONNECTION_REQUIRED", 413: "PAYLOAD_TOO_LARGE", 415: "UNSUPPORTED_MEDIA_TYPE",
      422: "VALIDATION_FAILED", 429: "RATE_LIMITED",
      502: "UPSTREAM_UNAVAILABLE", 503: "SERVICE_UNAVAILABLE",
    }[statusCode] ?? "INTERNAL_ERROR");
    this.retryable = options.retryable ?? [429, 502, 503, 504].includes(statusCode);
    this.action = options.action ?? (statusCode === 401 ? "Sign in again or reconnect the affected integration."
      : statusCode === 403 ? "Check the current team role and provider permissions."
      : this.retryable ? "Check dependency health and retry with backoff." : "Check the error reference and supplied input.");
  }
}

export const badRequest = (message: string) => new AppError(400, message);
export const unauthorized = (message = "Sign in required", code = "AUTH_REQUIRED") => new AppError(401, message, { code });
export const forbidden = (message = "You do not have permission to do this") => new AppError(403, message);
export const notFound = (message = "Not found") => new AppError(404, message);
export const conflict = (message: string) => new AppError(409, message);
export const notConfigured = (what: string) =>
  new AppError(503, `${what} is not configured; add it to config/config.yaml and restart the API`);
