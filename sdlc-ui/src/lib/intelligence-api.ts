import { request } from "./api";

export interface RepositoryIntelligence {
  run_id: string;
  commit_sha: string;
  indexed_at: string;
  query: string;
  truncated: boolean;
  truncation_reasons: string[];
  excluded_count: number;
  results_truncated: boolean;
  suggestions_truncated: boolean;
  matches: Array<{ path: string; line: number | null; excerpt: string | null }>;
  affected_components: Array<{ path: string; reason: string }>;
  relevant_tests: Array<{ path: string; reason: string }>;
  advisory: string;
}

export const intelligenceApi = {
  search: (runId: string, query: string, commitSha?: string) => {
    const params = new URLSearchParams({ query });
    if (commitSha) params.set("commit_sha", commitSha);
    return request<RepositoryIntelligence>(`/runs/${encodeURIComponent(runId)}/intelligence?${params}`);
  },
};
