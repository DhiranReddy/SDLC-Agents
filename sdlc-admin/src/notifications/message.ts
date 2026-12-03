export const notificationEvents = ["fix_started", "input_needed", "fix_prepared", "fix_ready", "fix_failed", "pr_raised", "pr_merged", "pr_closed", "review_approved", "review_changes_requested"] as const;
export type NotificationEvent = (typeof notificationEvents)[number];

export interface RunNotificationData {
  event: NotificationEvent;
  project: string;
  ticket_id: string;
  ticket_title: string;
  ticket_url: string | null;
  branch: string | null;
  base_branch: string;
  summary: string | null;
  error: string | null;
  question: string | null;
  changes: { files: number; added: number; removed: number } | null;
  checks: Array<{ name: string; status: string }>;
  test_steps: string[];
  acceptance_criteria: string[];
  pr_url: string | null;
  run_url: string;
}

export interface NotificationMessage {
  subject: string;
  /** Plain-text lines; each sender renders them in its own format. */
  lines: string[];
  sections: Array<{ title: string; items: string[] }>;
  links: Array<{ title: string; url: string }>;
}

const headline: Record<NotificationEvent, string> = {
  fix_started: "Fix started",
  input_needed: "Input needed",
  fix_prepared: "Fix prepared (waiting for push)",
  fix_ready: "Fix ready for review",
  fix_failed: "Fix failed",
  pr_raised: "Pull request raised",
  pr_merged: "Pull request merged",
  pr_closed: "Pull request closed",
  review_approved: "Review approved",
  review_changes_requested: "Review changes requested",
};

export function buildMessage(data: RunNotificationData): NotificationMessage {
  const unverified = data.event === "fix_ready" && data.checks.some((check) => check.name === "build_and_tests" && check.status === "skipped");
  const lines: string[] = [`Project: ${data.project}`];
  if (unverified) {
    lines.unshift("⚠ Not verified: the build and tests could not be run for this fix. Check out the branch, build and test it before merging.", "");
  }
  if (data.branch) lines.push(`Branch: ${data.branch} (from ${data.base_branch})`);
  if (data.changes) lines.push(`Changes: ${data.changes.files} files (+${data.changes.added} / -${data.changes.removed})`);
  if (data.checks.length) lines.push(`Checks: ${data.checks.map((check) => `${check.name} ${check.status}`).join(" | ")}`);
  if (data.summary) lines.push("", data.summary);
  if (data.question) lines.push("", `Question: ${data.question}`);
  if (data.error) lines.push("", `Reason: ${data.error}`);

  const sections: NotificationMessage["sections"] = [];
  if (data.event === "fix_ready" && data.test_steps.length) sections.push({ title: "How to test", items: data.test_steps });
  if (data.event === "fix_ready" && data.acceptance_criteria.length) {
    sections.push({ title: "Acceptance criteria to verify", items: data.acceptance_criteria.map((item, index) => `${index + 1}. ${item}`) });
  }
  const links = [
    { title: "View run", url: data.run_url },
    ...(data.ticket_url ? [{ title: "Open ticket", url: data.ticket_url }] : []),
    ...(data.pr_url ? [{ title: "Open pull request", url: data.pr_url }] : []),
  ];
  return { subject: `${unverified ? "Fix ready (not verified)" : headline[data.event]}: ${data.ticket_id}, ${data.ticket_title}`.slice(0, 250), lines, sections, links };
}

export function toText(message: NotificationMessage): string {
  return [
    message.subject,
    "",
    ...message.lines,
    ...message.sections.flatMap((section) => ["", section.title, ...section.items]),
    "",
    ...message.links.map((link) => `${link.title}: ${link.url}`),
  ].join("\n");
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function toHtml(message: NotificationMessage): string {
  const paragraphs = message.lines.map((line) => (line ? `<p style="margin:4px 0">${escape(line)}</p>` : "<br/>")).join("");
  const sections = message.sections.map((section) =>
    `<h3 style="margin:16px 0 4px">${escape(section.title)}</h3><pre style="background:#f6f8fa;padding:8px;white-space:pre-wrap">${section.items.map(escape).join("\n")}</pre>`).join("");
  const links = message.links.map((link) => `<a href="${escape(link.url)}">${escape(link.title)}</a>`).join(" &nbsp;|&nbsp; ");
  return `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px"><h2>${escape(message.subject)}</h2>${paragraphs}${sections}<p style="margin-top:16px">${links}</p></div>`;
}
