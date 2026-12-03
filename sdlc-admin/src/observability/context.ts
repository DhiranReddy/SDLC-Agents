import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/** Correlation data for whatever the current async call chain is doing (an HTTP request or a background job). */
export interface TraceContext {
  request_id?: string;
  job_id?: number;
  run_id?: string;
  project_id?: string;
  team_id?: string;
  user_id?: string;
  log?: {
    info: (object: object, message?: string) => void;
    warn: (object: object, message?: string) => void;
    error: (object: object, message?: string) => void;
  };
}

export const traceContext = new AsyncLocalStorage<TraceContext>();

export const REQUEST_ID_HEADER = "x-request-id";
const SANE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Reuses an incoming X-Request-Id when it is short and plain, otherwise makes a new one. */
export function requestIdFrom(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value && SANE_REQUEST_ID.test(value) ? value : randomUUID();
}

export function currentRequestId(): string | undefined {
  return traceContext.getStore()?.request_id;
}
