import { AppError } from "../errors.js";

export interface FailureDetails {
  error_code: string;
  retryable: boolean;
  action: string;
}

export function failureDetails(error: unknown): FailureDetails {
  if (error instanceof AppError) {
    return { error_code: error.code, retryable: error.retryable, action: error.action };
  }
  if (error instanceof Error && "statusCode" in error && typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) {
    return failureDetails(new AppError(error.statusCode, ""));
  }
  const message = error instanceof Error ? error.message : "";
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (/git .*failed/i.test(message) && /authentication failed|invalid username or token|could not read username/i.test(message)) {
    return { error_code: "SCM_AUTH_FAILED", retryable: false, action: "Reconnect the source-control account and verify repository permissions." };
  }
  if (["ECONNREFUSED", "ETIMEDOUT", "ECONNRESET", "ENOTFOUND"].includes(String(code))) {
    return { error_code: "DEPENDENCY_UNAVAILABLE", retryable: true, action: "Check dependency health, connectivity and timeout settings." };
  }
  if (code === "28P01") return { error_code: "DATABASE_AUTH_FAILED", retryable: false, action: "Check the database credentials and service configuration." };
  return { error_code: "INTERNAL_ERROR", retryable: false, action: "Search the support reference and stack trace in operator logs." };
}
