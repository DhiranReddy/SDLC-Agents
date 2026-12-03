import { API_URL, request } from "./api";

export interface ExecutionEvidence {
  version: number; run_id: string; source_sha: string | null; status: string;
  created_at: string; started_at: string | null; finished_at: string | null;
  provenance: { events: string; checks: string; diff: string; artifacts: string; retention_days: number; generated_at: string };
  expired: boolean; truncated: boolean;
  events: Array<{ id: string; step: string; level: string; message: string; data: unknown; data_truncated: boolean; created_at: string }>;
  checks: unknown; diff: { available: boolean; truncated: boolean; files: unknown; changed_files: unknown };
  artifacts: Array<{ id: string; kind: string; name: string; mime_type: string; bytes: number; content_hash: string; commit_sha: string; created_at: string }>;
}

export const evidenceApi = {
  get: (runId: string) => request<ExecutionEvidence>(`/runs/${encodeURIComponent(runId)}/evidence`),
  artifact: async (runId: string, artifactId: string): Promise<Blob> => {
    const token = window.localStorage.getItem("sdlc.access_token");
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(`${API_URL}/runs/${encodeURIComponent(runId)}/evidence/artifacts/${encodeURIComponent(artifactId)}`,
      { headers, credentials: "include", cache: "no-store" });
    if (!response.ok) throw new Error(response.status === 401 ? "Session expired. Sign in again." : "Artifact is unavailable or expired.");
    return response.blob();
  },
};

export function saveEvidenceBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
