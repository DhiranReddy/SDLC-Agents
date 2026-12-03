import { request } from "./api";

export interface ReadinessSnapshot {
  run_id: string; head_sha: string; checked_at: string; status: "ready" | "blocked" | "unknown"; merged: boolean;
  reasons: string[]; checks: Array<{ name: string; state: string }>; approvals: number; required_approvals: number;
  quality: { status: "passed" | "failed" | "not_configured"; reasons: string[] };
}
export interface ReleaseBundle {
  id: string; version: string; environment: string; status: "draft" | "published";
  content: {
    source_runs: Array<{
      run_id: string; commit_sha: string; pr_number: number; ticket_id: string; title: string; summary: string;
      requirements: Array<{ criterion: string; status: string; tests: string[]; test_check: string }>;
      checks: Array<{ name: string; status: string }>;
    }>;
    deployment_checks: string[]; rollback_instructions: string; notice: string;
  };
  content_hash: string; created_at: string; published_at: string | null; markdown: string;
}
export interface DeliveryAnalytics {
  days: number; environment: string; since: string; until: string; runs: number; merged_runs: number;
  merge_rate: number | null; request_to_observed_merge_seconds: number | null; lead_time_samples: number;
  successful_deployments: number; failed_deployments: number; deployment_frequency_per_day: number; workflow_failure_rate: number | null;
  unclassified_deployments: number; rollbacks: number; reported_recovery_seconds: number | null; recovery_samples: number;
  unresolved_reported_incidents: number; estimated_run_cost_usd: number | null; priced_cost_usd: number; unpriced_runs: number;
  spend_per_merged_fix_usd: number | null; legacy_deliveries_without_completion_time: number;
  by_model: Array<{ model: string; runs: number; merged: number; failed: number; input_tokens: number; output_tokens: number; estimated_cost_usd: number | null }>;
  methodology: string[];
}
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const productionApi = {
  readiness: (runId: string) => request<ReadinessSnapshot>(`/runs/${runId}/readiness/refresh`, json({})),
  bundles: (projectId: string) => request<{ items: ReleaseBundle[] }>(`/projects/${projectId}/release-bundles`),
  draft: (projectId: string, body: { version: string; environment: string; run_ids: string[]; deployment_checks: string[]; rollback_instructions: string }) =>
    request<ReleaseBundle>(`/projects/${projectId}/release-bundles`, json(body)),
  publish: (projectId: string, bundle: ReleaseBundle) => request<ReleaseBundle>(`/projects/${projectId}/release-bundles/${bundle.id}/publish`,
    json({ approved: true, checks_confirmed: true, content_hash: bundle.content_hash })),
  analytics: (projectId: string, days: number, environment: string) =>
    request<DeliveryAnalytics>(`/projects/${projectId}/delivery-analytics?${new URLSearchParams({ days: String(days), environment })}`),
};
