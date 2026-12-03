import { json, request } from "./api";

export type TeamReviewDecision = "approved" | "changes_requested";

export interface TeamReviewRecord {
  id?: string;
  revision: string;
  decision: TeamReviewDecision;
  comment: string | null;
  reviewer_user_id: string;
  created_at: string;
}

export interface TeamReviewState {
  revision: string | null;
  can_review: boolean;
  decision: TeamReviewRecord | null;
  items: TeamReviewRecord[];
}

export const teamReviewApi = {
  get: (runId: string) => request<TeamReviewState>(`/runs/${runId}/review`),
  decide: (runId: string, revision: string, decision: TeamReviewDecision, comment?: string) =>
    request<TeamReviewState>(`/runs/${runId}/review`, json({ revision, decision, ...(comment ? { comment } : {}) })),
};
