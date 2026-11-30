export const runStatuses = [
  "queued",
  "provisioning",
  "cloning",
  "analyzing",
  "awaiting_approval",
  "rejected",
  "implementing",
  "verifying",
  "pushing",
  "opening_pr",
  "succeeded",
  "failed",
  "cancelled",
] as const;

export type RunStatus = (typeof runStatuses)[number];
export type Severity = "low" | "medium" | "high";
export type ChangeType = "add" | "modify" | "delete" | "rename";

export interface AuthenticatedUser {
  id: string;
  org_id: string;
  email: string;
  name: string | null;
  role: "owner" | "approver" | "member";
  can_approve: boolean;
}

export interface Finding {
  id: string;
  ordinal: number;
  file_path: string;
  symbol: Record<string, string> | null;
  line_start: number | null;
  line_end: number | null;
  change_type: ChangeType;
  rationale: string;
  proposed_change: string;
  diff_sketch: string | null;
  blast_radius: string[];
  tests_affected: string[];
  risk: Severity;
  confidence: Severity;
  is_approved: boolean | null;
}

export interface RunRecord {
  id: string;
  project_id: string;
  title: string;
  status: RunStatus;
  intake_kind: string;
  intake_payload: Record<string, unknown>;
  analysis_risk: Severity | null;
  head_branch: string | null;
  pr_url: string | null;
  created_at: string;
  finished_at: string | null;
  base_branch: string | null;
  head_sha: string | null;
  pr_number: number | null;
  analysis_summary: string | null;
  analysis_confidence: Severity | null;
  analysis_hash: string | null;
  error_message: string | null;
  tokens_used: number;
  started_at: string | null;
  findings?: Finding[];
}
