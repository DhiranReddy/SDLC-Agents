import { request } from "./api";

export type Kind = "sarif" | "coverage" | "dependencies";
export type Severity = "critical" | "high" | "medium" | "low" | "info";
export interface Policy { enabled: boolean; required_kinds: Kind[]; blocked_severities: Severity[]; blocked_licenses: string[]; minimum_coverage: number | null }
export interface Report { id: string; commit_sha: string; kind: Kind; source: string; recorded_by: string; provenance: "operator_imported"; evidence: { findings: { name: string; severity: Severity; license?: string }[]; coverage?: number }; created_at: string }
export interface Exception { id: string; commit_sha: string; target_type: "policy" | "finding"; target_key: string; reason: string; expires_at: string; created_by: string; created_at: string; revoked_at: string | null; revoked_by: string | null }
export interface Gate { status: "passed" | "failed" | "not_configured"; reasons: string[] }
const root = (id: string) => `/projects/${encodeURIComponent(id)}/quality`;
const json = (method: string, value: unknown): RequestInit => ({ method, body: JSON.stringify(value) });
export const qualityApi = {
  policy: (id: string) => request<Policy>(`${root(id)}/policy`),
  savePolicy: (id: string, policy: Policy) => request<Policy>(`${root(id)}/policy`, json("PUT", policy)),
  reports: (id: string) => request<{ items: Report[] }>(`${root(id)}/reports`),
  importReport: (id: string, value: { commit_sha: string; kind: Kind; source: string; payload: unknown }) => request<Report>(`${root(id)}/reports`, json("POST", value)),
  gate: (id: string, sha: string) => request<Gate>(`${root(id)}/gate?commit_sha=${encodeURIComponent(sha)}`),
  exceptions: (id: string) => request<{ items: Exception[] }>(`${root(id)}/exceptions`),
  createException: (id: string, value: { commit_sha: string; target_type: "finding" | "policy"; target_key: string; reason: string; expires_at: string }) => request<Exception>(`${root(id)}/exceptions`, json("POST", value)),
  revokeException: (id: string, exceptionId: string) => request<Exception>(`${root(id)}/exceptions/${encodeURIComponent(exceptionId)}/revoke`, { method: "POST" }),
};
