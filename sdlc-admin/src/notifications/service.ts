import { audit } from "../audit.js";
import { settings } from "../config.js";
import { pool, type Queryable } from "../db.js";
import { notFound } from "../errors.js";
import { enqueueJob, registerJobHandler } from "../jobs/queue.js";
import { mailProvider } from "../mail/mailer.js";
import type { AuthenticatedUser } from "../models.js";
import { decryptSecret, encryptSecret } from "../secrets.js";
import type { TicketDetails } from "../tickets/common.js";
import { buildMessage, type NotificationEvent, type RunNotificationData } from "./message.js";
import { deliver, validateTarget, type ChannelKind } from "./senders.js";

export interface ChannelInput {
  kind: ChannelKind;
  name: string;
  target: string;
  project_id?: string | null;
  events: NotificationEvent[];
}

interface ChannelRow {
  id: string;
  project_id: string | null;
  kind: ChannelKind;
  name: string;
  events: string[];
  is_enabled: boolean;
  created_at: Date;
}

function channelOut(row: ChannelRow) {
  return { ...row, created_at: row.created_at.toISOString() };
}

export async function createChannel(user: AuthenticatedUser, input: ChannelInput) {
  if (input.project_id) {
    const project = await pool.query("SELECT 1 FROM projects WHERE id = $1 AND org_id = $2", [input.project_id, user.org_id]);
    if (!project.rowCount) throw notFound("Project not found");
  }
  const target = validateTarget(input.kind, input.target);
  const result = await pool.query<ChannelRow>(
    `INSERT INTO notification_channels (org_id, project_id, kind, name, target_ciphertext, events)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, project_id, kind, name, events, is_enabled, created_at`,
    [user.org_id, input.project_id ?? null, input.kind, input.name.trim(), encryptSecret(target), [...new Set(input.events)]],
  );
  await audit(user.org_id, user.email, "notification_channel.create", { channel_id: result.rows[0].id, kind: input.kind });
  return channelOut(result.rows[0]);
}

export async function listChannels(orgId: string) {
  const result = await pool.query<ChannelRow>(
    "SELECT id, project_id, kind, name, events, is_enabled, created_at FROM notification_channels WHERE org_id = $1 ORDER BY created_at",
    [orgId],
  );
  return result.rows.map(channelOut);
}

export async function deleteChannel(user: AuthenticatedUser, channelId: string) {
  const result = await pool.query("DELETE FROM notification_channels WHERE id = $1 AND org_id = $2", [channelId, user.org_id]);
  if (!result.rowCount) throw notFound("Notification channel not found");
  await audit(user.org_id, user.email, "notification_channel.delete", { channel_id: channelId });
}

/** Sends a sample message straight away so the user can check the channel is wired correctly. */
export async function testChannel(user: AuthenticatedUser, channelId: string) {
  const result = await pool.query<{ kind: ChannelKind; target_ciphertext: string }>(
    "SELECT kind, target_ciphertext FROM notification_channels WHERE id = $1 AND org_id = $2",
    [channelId, user.org_id],
  );
  const row = result.rows[0];
  if (!row) throw notFound("Notification channel not found");
  await deliver(row.kind, decryptSecret(row.target_ciphertext), buildMessage({
    event: "fix_ready",
    project: "Sample project",
    ticket_id: "BUG-7325",
    ticket_title: "Login button disabled after password reset (test message)",
    ticket_url: null,
    branch: "ai-fix/BUG-7325-login-button-disabled",
    base_branch: "dev",
    summary: "This is a test notification from SDLC Agent.",
    error: null,
    question: null,
    changes: { files: 3, added: 42, removed: 8 },
    checks: [{ name: "build", status: "passed" }, { name: "test", status: "passed" }],
    test_steps: ["git fetch && git checkout ai-fix/BUG-7325-login-button-disabled", "npm install && npm run dev"],
    acceptance_criteria: ["After resetting the password, the login button is enabled."],
    pr_url: null,
    run_url: settings.APP_FRONTEND_URL,
  }));
  return { sent: true };
}

interface RunRow {
  id: string;
  org_id: string;
  project_id: string;
  project_name: string;
  requester_email: string | null;
  ticket_snapshot: TicketDetails;
  branch: string | null;
  base_branch: string;
  summary: string | null;
  error: string | null;
  test_instructions: string | null;
  changed_files: Array<{ path: string; added: number; removed: number }>;
  check_results: Array<{ name: string; status: string }>;
  pr_url: string | null;
}

/**
 * Queues one delivery job per enabled channel subscribed to the event (org-wide or for the run's project), plus an
 * email to the user who started the run from the app's mailbox unless one of those channels already reaches them.
 * Pass `db` to enqueue inside the caller's transaction.
 */
export async function notifyRun(runId: string, event: NotificationEvent, extra: { question?: string } = {}, db: Queryable = pool): Promise<void> {
  const run = await db.query<RunRow>(
    `SELECT r.id, r.org_id, r.project_id, p.name AS project_name, u.email AS requester_email, r.ticket_snapshot, r.branch,
            r.base_branch, r.summary, r.error, r.test_instructions, r.changed_files, r.check_results, r.pr_url
     FROM agent_runs r JOIN projects p ON p.id = r.project_id LEFT JOIN users u ON u.id = r.requested_by_id WHERE r.id = $1`,
    [runId],
  );
  const row = run.rows[0];
  if (!row) return;
  const channels = await db.query<{ id: string; kind: ChannelKind; target_ciphertext: string }>(
    `SELECT id, kind, target_ciphertext FROM notification_channels
     WHERE org_id = $1 AND is_enabled AND $2 = ANY(events) AND (project_id IS NULL OR project_id = $3)`,
    [row.org_id, event, row.project_id],
  );
  const provider = mailProvider();
  const requester = settings.NOTIFICATIONS_EMAIL_REQUESTER && provider !== "log" ? row.requester_email?.toLowerCase() ?? null : null;
  const requesterCovered = requester !== null && channels.rows.some((channel) =>
    (channel.kind === "gmail" || channel.kind === "outlook") && decryptSecret(channel.target_ciphertext).toLowerCase().split(",").includes(requester));
  if (!channels.rows.length && (!requester || requesterCovered)) return;
  const files = row.changed_files ?? [];
  const data: RunNotificationData = {
    event,
    project: row.project_name,
    ticket_id: row.ticket_snapshot.ticket_id,
    ticket_title: row.ticket_snapshot.title,
    ticket_url: row.ticket_snapshot.url,
    branch: row.branch,
    base_branch: row.base_branch,
    summary: row.summary,
    error: event === "fix_failed" ? row.error : null,
    question: extra.question ?? null,
    changes: files.length
      ? { files: files.length, added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0) }
      : null,
    checks: (row.check_results ?? []).map(({ name, status }) => ({ name, status })),
    test_steps: (row.test_instructions ?? "").split("\n").filter((line) => line.trim()),
    acceptance_criteria: (row.ticket_snapshot.acceptance_criteria ?? "").split("\n").map((line) => line.replace(/^[-*\d.)\s]+/, "").trim()).filter(Boolean),
    pr_url: row.pr_url,
    run_url: `${settings.APP_FRONTEND_URL}/runs/${row.id}`,
  };
  for (const channel of channels.rows) {
    const notification = await db.query<{ id: string }>(
      "INSERT INTO notifications (channel_id, run_id, event) VALUES ($1, $2, $3) RETURNING id",
      [channel.id, runId, event],
    );
    await enqueueJob("notify", { notification_id: notification.rows[0].id, channel_id: channel.id, data }, { maxAttempts: 5 }, db);
  }
  if (requester && !requesterCovered) {
    await enqueueJob("notify_requester", { to: requester, provider, data }, { maxAttempts: 5 }, db);
  }
}

registerJobHandler("notify_requester", {
  run: async (payload) => {
    await deliver(payload.provider as "gmail" | "outlook", String(payload.to), buildMessage(payload.data as RunNotificationData));
  },
});

registerJobHandler("notify", {
  run: async (payload) => {
    const channel = await pool.query<{ kind: ChannelKind; target_ciphertext: string }>(
      "SELECT kind, target_ciphertext FROM notification_channels WHERE id = $1",
      [payload.channel_id],
    );
    const row = channel.rows[0];
    if (!row) return;
    await deliver(row.kind, decryptSecret(row.target_ciphertext), buildMessage(payload.data as RunNotificationData));
    await pool.query("UPDATE notifications SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1", [payload.notification_id]);
  },
  onAbandoned: async (payload, error) => {
    await pool.query("UPDATE notifications SET status = 'failed', error = $2 WHERE id = $1", [payload.notification_id, error.slice(0, 2000)]);
  },
});
