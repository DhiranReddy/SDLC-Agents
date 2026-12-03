import { z } from "zod";

export const pullRequestApprovalSchema = z.object({
  run_id: z.string().uuid(),
  branch: z.string().min(1),
  base_branch: z.string().min(1),
  manual_url: z.string().url().startsWith("https://").optional(),
  revision: z.string().min(1).max(128).optional(),
});

export type PullRequestApproval = z.infer<typeof pullRequestApprovalSchema>;

export const pushApprovalSchema = z.object({
  run_id: z.string().uuid(),
  revision: z.string().min(1).max(128),
  base_branch: z.string().min(1),
});

export type PushApproval = z.infer<typeof pushApprovalSchema>;

/** Human-readable names for the platform tools, shown as steps under an agent reply. */
export const TOOL_LABELS: Record<string, string> = {
  list_connections: "Checked connected accounts",
  connect_account: "Created a sign-in link",
  list_repositories: "Listed repositories",
  onboard_project: "Onboarded project",
  connect_ticket_system: "Connected ticket system",
  list_projects: "Listed projects",
  get_project: "Read project details",
  get_ticket: "Read ticket",
  propose_plan: "Proposed a fix plan",
  start_fix: "Started fix run",
  retry_fix: "Retried fix run",
  get_run_status: "Checked run status",
  list_my_runs: "Listed fix runs",
  raise_pull_request: "Prepared pull request approval",
  push_prepared_fix: "Prepared branch push",
  close_pull_request: "Closed pull request",
  cancel_fix: "Cancelled fix run",
  list_notification_channels: "Listed notification channels",
  add_notification_channel: "Added notification channel",
  test_notification_channel: "Sent test notification",
};

/** "list_my_runs" -> "List my runs" for tools without a label (e.g. external MCP servers). */
export function toolLabel(name: string): string {
  if (TOOL_LABELS[name]) return TOOL_LABELS[name];
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[_\-\s]+/).filter(Boolean).join(" ").toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

const firstLine = (text: string, max = 160) => {
  const line = text.split(/\r?\n/).find((item) => item.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** Short description of a tool call: what it acted on, or why it failed. */
export function toolSummary(input: unknown, result?: { is_error: boolean; text: string }): string {
  if (result?.is_error) return firstLine(result.text) || "Failed";
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const parts = ["ticket_id", "project_name", "provider", "kind", "search"]
    .map((key) => args[key])
    .filter((value): value is string => typeof value === "string" && value.trim() !== "");
  if (typeof args.run_id === "string") parts.push(`run ${args.run_id.slice(0, 8)}`);
  return firstLine(parts.join(" · "), 120);
}
