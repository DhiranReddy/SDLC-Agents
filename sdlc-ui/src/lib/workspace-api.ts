import { request } from "./api";

export interface Preview {
  id: string; run_id: string; commit_sha: string; status: "starting" | "ready" | "failed" | "stopped" | "expired";
  command: string; port: number; error: string | null; created_at: string; expires_at: string;
  browser_status: "running" | "passed" | "failed" | null; browser_checked_at: string | null;
}
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const workspaceApi = {
  status: (runId: string) => request<{ enabled: boolean; reason: string | null; current: Preview | null }>(`/runs/${runId}/preview`),
  start: (runId: string, input: { approved: true; commit_sha: string; command: string; port: number; ttl_minutes: number }) =>
    request<Preview>(`/runs/${runId}/preview`, json(input)),
  stop: (runId: string, id: string) => request<{ stopped: true }>(`/runs/${runId}/preview/${id}/stop`, json({ approved: true })),
  link: (runId: string, id: string) => request<{ url: string; expires_in_seconds: number }>(`/runs/${runId}/preview/${id}/link`, json({})),
  verify: (runId: string, id: string, path: string) => request<{ passed: boolean; artifacts: Array<{ id: string }> }>(
    `/runs/${runId}/preview/${id}/verify`, json({ approved: true, path })),
};
