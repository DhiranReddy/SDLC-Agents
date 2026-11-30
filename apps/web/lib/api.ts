export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

// Phase 0 development auth stub. Phase 1 replaces this with a real session.
export const DEV_USER =
  process.env.NEXT_PUBLIC_DEV_USER ?? "dev@example.com";

export type RunStatus =
  | "queued"
  | "provisioning"
  | "cloning"
  | "analyzing"
  | "awaiting_approval"
  | "rejected"
  | "implementing"
  | "verifying"
  | "pushing"
  | "opening_pr"
  | "succeeded"
  | "failed"
  | "cancelled";

export type Severity = "low" | "medium" | "high";

export interface Finding {
  id: string;
  ordinal: number;
  file_path: string;
  symbol: { kind?: string; class?: string; name?: string } | null;
  line_start: number | null;
  line_end: number | null;
  change_type: "add" | "modify" | "delete" | "rename";
  rationale: string;
  proposed_change: string;
  diff_sketch: string | null;
  blast_radius: string[];
  tests_affected: string[];
  risk: Severity;
  confidence: Severity;
  is_approved: boolean | null;
}

export interface RunSummary {
  id: string;
  project_id: string;
  title: string;
  status: RunStatus;
  intake_kind: string;
  analysis_risk: Severity | null;
  head_branch: string | null;
  pr_url: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface RunDetail extends RunSummary {
  intake_payload: Record<string, unknown>;
  base_branch: string | null;
  analysis_summary: string | null;
  analysis_confidence: Severity | null;
  analysis_hash: string | null;
  error_message: string | null;
  tokens_used: number;
  findings: Finding[];
}

export interface Project {
  id: string;
  name: string;
  full_name: string;
  default_base_branch: string;
  branch_template: string;
  is_active: boolean;
}

export interface RunEvent {
  seq: number;
  node: string;
  level: string;
  message: string;
  data: Record<string, unknown> | null;
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "X-Dev-User": DEV_USER,
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      // response had no JSON body; keep the status text
    }
    throw new Error(detail);
  }

  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export const api = {
  listRuns: () => request<Page<RunSummary>>("/runs?limit=50"),
  getRun: (id: string) => request<RunDetail>(`/runs/${id}`),
  listProjects: () => request<Page<Project>>("/projects"),

  createRun: (body: { project_id: string; prompt: string; title?: string }) =>
    request<RunDetail>("/runs", { method: "POST", body: JSON.stringify(body) }),

  decide: (
    runId: string,
    body: {
      decision: "approved" | "rejected";
      analysis_hash: string;
      approved_finding_ids: string[];
      comment?: string;
    },
  ) =>
    request<unknown>(`/runs/${runId}/approval`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  streamUrl: (runId: string, afterSeq = 0) =>
    `${API_URL}/runs/${runId}/stream?after_seq=${afterSeq}`,
};

export const STATUS_LABELS: Record<RunStatus, string> = {
  queued: "Queued",
  provisioning: "Provisioning",
  cloning: "Cloning",
  analyzing: "Analysing",
  awaiting_approval: "Awaiting approval",
  rejected: "Rejected",
  implementing: "Implementing",
  verifying: "Verifying",
  pushing: "Pushing",
  opening_pr: "Opening PR",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
};
