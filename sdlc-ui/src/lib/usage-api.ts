import { json, request } from "./api";

export interface UsageTally {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cost: number | null;
}

export interface UsageBreakdown extends UsageTally {
  key: string | null;
  label: string;
}

export interface UsageSummary {
  days: number;
  since: string;
  scope: "org" | "self";
  totals: UsageTally & { chat_tokens: number; run_tokens: number; chat_replies: number; runs: number; cost_partial: boolean };
  by_model: Array<UsageBreakdown & { source: "chat" | "run" }>;
  by_project: UsageBreakdown[];
  by_user: UsageBreakdown[];
  daily: Array<{ date: string; input_tokens: number; output_tokens: number; chat_tokens: number; run_tokens: number; total_tokens: number }>;
  runs_by_status: Array<{ status: string; count: number }>;
  budget: { monthly_token_budget: number | null; month_to_date_tokens: number; percent_used: number | null; month_start: string };
  prices_configured: boolean;
}

export const usageApi = {
  summary: (days: number) => request<UsageSummary>(`/usage/summary?days=${days}`),
  setBudget: (monthlyTokenBudget: number | null) =>
    request<{ monthly_token_budget: number | null }>("/usage/budget", { ...json({ monthly_token_budget: monthlyTokenBudget }), method: "PUT" }),
};

/** 1234 -> "1.2K", 2_500_000 -> "2.5M". */
export function compactTokens(value: number): string {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function formatCost(value: number | null): string {
  if (value === null) return "—";
  return new Intl.NumberFormat("en", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: value < 1 ? 4 : 2 }).format(value);
}
