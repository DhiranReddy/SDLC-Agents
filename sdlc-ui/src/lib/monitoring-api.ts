import { request } from "./api";

export interface MonitoringConfig { enabled: boolean; configured: boolean }
export interface MonitoringProposal {
  id: string;
  status: "pending" | "approving" | "started" | "rejected";
  alert: { source: string; service: string; environment: string; observedAt: string; severity: string; summary: string };
  release_id: string | null;
  release_version: string | null;
  correlation: "explicit" | "candidate" | "none";
  run_id: string | null;
  created_at: string;
  reviewed_at: string | null;
}

const base = (project: string) => `/projects/${encodeURIComponent(project)}/monitoring`;
export const monitoringApi = {
  config: (project: string) => request<MonitoringConfig>(base(project)),
  setConfig: (project: string, enabled: boolean) => request<MonitoringConfig>(base(project), {
    method: "PUT", body: JSON.stringify({ enabled }),
  }),
  rotate: (project: string) => request<{ secret: string }>(`${base(project)}/secret`, { method: "POST" }),
  proposals: (project: string) => request<{ items: MonitoringProposal[] }>(`${base(project)}/proposals`),
  approve: (project: string, proposal: string) => request<{ proposal_id: string; run_id: string; status: "started" }>(
    `${base(project)}/proposals/${encodeURIComponent(proposal)}/approve`,
    { method: "POST", body: JSON.stringify({ approved: true }) },
  ),
  reject: (project: string, proposal: string) => request<{ proposal_id: string; status: "rejected" }>(
    `${base(project)}/proposals/${encodeURIComponent(proposal)}/reject`,
    { method: "POST", body: JSON.stringify({ rejected: true }) },
  ),
};
