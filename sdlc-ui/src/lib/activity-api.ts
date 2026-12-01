import { request, type Role } from "./api";

export interface TeamHealth {
  period_days: number;
  runs: { total: number; active: number; prepared: number; pushed: number; failed: number; cancelled: number; needs_input: number };
  /** Percent, or null when nothing finished in the period. */
  success_rate: number | null;
  avg_run_minutes: number | null;
  prompts: number;
  active_users: number;
  tokens: number;
  failures: Array<{ run_id: string; ticket_id: string; project: string; error: string | null; finished_at: string | null }>;
}

export interface MemberActivity {
  user_id: string;
  name: string | null;
  email: string;
  role: Role;
  is_active: boolean;
  last_sign_in_at: string | null;
  last_active_at: string | null;
  sessions: number;
  active_minutes: number;
  prompts: number;
  runs_started: number;
  runs_pushed: number;
  runs_failed: number;
  prs_raised: number;
  prs_closed: number;
  tokens: number;
}

export interface ActivitySummary {
  health: TeamHealth;
  members: MemberActivity[];
}

export type SessionStatus = "active" | "signed_out" | "expired";

export interface SignInSession {
  id: string;
  user_id: string;
  name: string | null;
  email: string;
  signed_in_at: string;
  last_active_at: string;
  ended_at: string | null;
  status: SessionStatus;
  ended_reason: string | null;
  duration_minutes: number;
  ip: string | null;
  user_agent: string | null;
}

export interface PromptEntry {
  id: number;
  user_id: string;
  name: string | null;
  email: string;
  chat_id: string;
  chat_title: string;
  project: string | null;
  content: string;
  created_at: string;
}

function query(params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

/** Super admin only. */
export const activityApi = {
  summary: (days: number) => request<ActivitySummary>(`/team/activity${query({ days })}`),
  sessions: (params: { user_id?: string | null; before?: string | null; limit?: number }) =>
    request<{ items: SignInSession[]; next_before: string | null }>(`/team/activity/sessions${query(params)}`),
  prompts: (params: { user_id?: string | null; search?: string | null; before?: number | null; limit?: number }) =>
    request<{ items: PromptEntry[]; next_before: number | null }>(`/team/activity/prompts${query(params)}`),
};

/** A short "Chrome on Windows" style description of a user agent; "Unknown browser" when it can't tell. */
export function describeUserAgent(userAgent: string | null | undefined): string {
  if (!userAgent) return "Unknown browser";
  const ua = userAgent;
  const browser = /Edg(?:e|A|iOS)?\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : /curl\//i.test(ua) ? "curl"
    : null;
  const os = /Windows/.test(ua) ? "Windows"
    : /iPhone|iPad|iPod/.test(ua) ? "iOS"
    : /Mac OS X|Macintosh/.test(ua) ? "macOS"
    : /Android/.test(ua) ? "Android"
    : /CrOS/.test(ua) ? "ChromeOS"
    : /Linux/.test(ua) ? "Linux"
    : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown browser";
}
