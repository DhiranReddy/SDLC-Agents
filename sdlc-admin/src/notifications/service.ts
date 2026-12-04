import { audit } from "../audit.js";
import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { badRequest, notFound } from "../errors.js";
import { enqueueJob, registerJobHandler } from "../jobs/queue.js";
import { mailProvider } from "../mail/mailer.js";
import type { AuthenticatedUser } from "../models.js";
import { decryptSecret, encryptSecret } from "../secrets.js";
import type { WorkItemDetails } from "../tickets/common.js";
import { buildMessage, notificationEvents, type NotificationEvent, type RunNotificationData } from "./message.js";
import { deliver, deliverEmail, validateTarget, type ChannelKind, type EmailProvider } from "./senders.js";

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
  connection_method: "manual" | "slack_oauth" | "telegram_pairing";
  destination: string | null;
  last_tested_at: Date | null;
  last_error: string | null;
}

const channelColumns = "id, project_id, kind, name, events, is_enabled, created_at, connection_method, destination, last_tested_at, last_error";

function channelOut(row: ChannelRow) {
  return { ...row, created_at: row.created_at.toISOString(), last_tested_at: row.last_tested_at?.toISOString() ?? null };
}

export async function createChannel(
  user: AuthenticatedUser,
  input: ChannelInput,
  db: Queryable = pool,
  connection: { method: ChannelRow["connection_method"]; destination: string } | null = null,
) {
  if (input.kind === "telegram" && connection?.method !== "telegram_pairing") {
    throw badRequest("Use Connect Telegram and confirm the paired private chat before enabling notifications.");
  }
  if (input.project_id) {
    const project = await db.query("SELECT 1 FROM projects WHERE id = $1 AND org_id = $2", [input.project_id, user.org_id]);
    if (!project.rowCount) throw notFound("Project not found");
  }
  const target = validateTarget(input.kind, input.target);
  const result = await db.query<ChannelRow>(
    `INSERT INTO notification_channels (org_id, project_id, kind, name, target_ciphertext, events, connection_method, destination)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${channelColumns}`,
    [user.org_id, input.project_id ?? null, input.kind, input.name.trim(), encryptSecret(target), [...new Set(input.events)],
      connection?.method ?? "manual", connection?.destination.slice(0, 200) ?? null],
  );
  await audit(user.org_id, user.email, "notification_channel.create", { channel_id: result.rows[0].id, kind: input.kind }, db);
  return channelOut(result.rows[0]);
}

export async function listChannels(orgId: string) {
  const result = await pool.query<ChannelRow>(
    `SELECT ${channelColumns} FROM notification_channels WHERE org_id = $1 ORDER BY created_at`,
    [orgId],
  );
  return result.rows.map(channelOut);
}

export async function updateChannel(user: AuthenticatedUser, channelId: string, input: {
  name: string; project_id: string | null; events: NotificationEvent[]; is_enabled: boolean;
}) {
  if (input.project_id) {
    const project = await pool.query("SELECT 1 FROM projects WHERE id = $1 AND org_id = $2", [input.project_id, user.org_id]);
    if (!project.rowCount) throw notFound("Project not found");
  }
  const result = await pool.query<ChannelRow>(
    `UPDATE notification_channels SET name = $3, project_id = $4, events = $5, is_enabled = $6
     WHERE id = $1 AND org_id = $2 RETURNING ${channelColumns}`,
    [channelId, user.org_id, input.name.trim(), input.project_id, [...new Set(input.events)], input.is_enabled],
  );
  if (!result.rows[0]) throw notFound("Notification channel not found");
  await audit(user.org_id, user.email, "notification_channel.update", { channel_id: channelId });
  return channelOut(result.rows[0]);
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
  try {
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
  } catch (error) {
    await pool.query("UPDATE notification_channels SET last_error = 'Test delivery failed. Check the destination or reconnect, then send another test.' WHERE id = $1 AND org_id = $2", [channelId, user.org_id]);
    throw error;
  }
  await pool.query("UPDATE notification_channels SET last_tested_at = now(), last_error = NULL WHERE id = $1 AND org_id = $2", [channelId, user.org_id]);
  return { sent: true };
}

interface RunRow {
  id: string;
  org_id: string;
  project_id: string;
  project_name: string;
  requester_email: string | null;
  requester_id: string | null;
  ticket_snapshot: WorkItemDetails;
  branch: string | null;
  base_branch: string;
  summary: string | null;
  error: string | null;
  test_instructions: string | null;
  changed_files: Array<{ path: string; added: number; removed: number }>;
  check_results: Array<{ name: string; status: string }>;
  pr_url: string | null;
  revision: string | null;
  personal: boolean;
}

/**
 * Queues one delivery job per enabled channel subscribed to the event (org-wide or for the run's project), plus an
 * email to the user who started the run from the app's mailbox unless one of those channels already reaches them.
 * Pass `db` to enqueue inside the caller's transaction.
 */
export async function notifyRun(runId: string, event: NotificationEvent, extra: { question?: string } = {}, db: Queryable = pool): Promise<void> {
  const run = await db.query<RunRow>(
    `SELECT r.id, r.org_id, r.project_id, p.name AS project_name, u.id AS requester_id, u.email AS requester_email, r.ticket_snapshot, r.branch,
            r.base_branch, r.summary, r.error, r.test_instructions, r.changed_files, r.check_results, r.pr_url,
            run_review_revision(r) AS revision, (o.personal_owner_id IS NOT NULL) AS personal
     FROM agent_runs r JOIN projects p ON p.id = r.project_id JOIN orgs o ON o.id = r.org_id
     LEFT JOIN users u ON u.id = r.requested_by_id WHERE r.id = $1`,
    [runId],
  );
  const row = run.rows[0];
  if (!row) return;
  const revisionKey = row.revision ?? "event";
  const recipients = await db.query<{ id: string; email: string; reviewer: boolean }>(
    `SELECT u.id, u.email, ($3::boolean AND (($4 = 'fix_prepared' AND m.role IN ('developer', 'super_admin'))
      OR ($4 = 'fix_ready' AND m.role = 'super_admin'))) AS reviewer
     FROM team_memberships m JOIN users u ON u.id = m.user_id AND u.is_active
     WHERE m.org_id = $1 AND m.is_active AND (
       u.id = $2 OR ($3::boolean AND (($4 = 'fix_prepared' AND m.role IN ('developer', 'super_admin'))
         OR ($4 = 'fix_ready' AND m.role = 'super_admin'))))`,
    [row.org_id, row.requester_id, !row.personal, event],
  );
  for (const recipient of recipients.rows) {
    const preference = await db.query<{ enabled: boolean }>(
      "SELECT enabled FROM user_notification_preferences WHERE user_id = $1 AND event = $2",
      [recipient.id, event],
    );
    if (preference.rows[0]?.enabled ?? true) {
      await db.query(
        "INSERT INTO user_notifications (user_id, run_id, event, revision_key) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, run_id, event, revision_key) DO NOTHING",
        [recipient.id, runId, event, revisionKey],
      );
    }
  }
  const channels = await db.query<{ id: string; kind: ChannelKind; target_ciphertext: string }>(
    `SELECT id, kind, target_ciphertext FROM notification_channels
     WHERE org_id = $1 AND is_enabled AND $2 = ANY(events) AND (project_id IS NULL OR project_id = $3)`,
    [row.org_id, event, row.project_id],
  );
  const provider = mailProvider();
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
    run_url: `${settings.APP_FRONTEND_URL}/runs/${row.id}?team=${encodeURIComponent(row.org_id)}`,
  };
  const handoffData: RunNotificationData = {
    ...data, ticket_title: "Review required", ticket_url: null, summary: null, error: null, question: null,
    test_steps: [], acceptance_criteria: [], checks: [], changes: null,
  };
  const channelData = !row.personal && ["fix_prepared", "fix_ready", "review_approved", "review_changes_requested"].includes(event) ? handoffData : data;
  for (const channel of channels.rows) {
    const notification = await db.query<{ id: string }>(
      `INSERT INTO notifications (channel_id, run_id, event, revision_key) VALUES ($1, $2, $3, $4)
       ON CONFLICT (channel_id, run_id, event, revision_key) WHERE revision_key <> '' DO NOTHING RETURNING id`,
      [channel.id, runId, event, revisionKey],
    );
    if (notification.rows[0]) await enqueueJob("notify", { notification_id: notification.rows[0].id, channel_id: channel.id, data: channelData }, { maxAttempts: 5 }, db);
  }
  if (provider !== "log") for (const recipient of recipients.rows) {
    if (!recipient.reviewer && !settings.NOTIFICATIONS_EMAIL_REQUESTER) continue;
    const covered = channels.rows.some((channel) => (channel.kind === "gmail" || channel.kind === "outlook" || channel.kind === "resend")
      && decryptSecret(channel.target_ciphertext).toLowerCase().split(",").includes(recipient.email.toLowerCase()));
    if (covered) continue;
    const delivery = await db.query<{ id: string }>(
      `INSERT INTO user_notification_deliveries (user_id, run_id, event, revision_key)
       VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, run_id, event, revision_key) DO NOTHING RETURNING id`,
      [recipient.id, runId, event, revisionKey],
    );
    if (!delivery.rows[0]) continue;
    const emailData = recipient.reviewer ? handoffData : data;
    await enqueueJob("notify_requester", { delivery_id: delivery.rows[0].id, provider, data: emailData }, { maxAttempts: 5 }, db);
  }
}

export interface InboxItem {
  id: string;
  run_id: string;
  org_id: string;
  event: NotificationEvent;
  project: string;
  ticket_id: string;
  ticket_title: string;
  created_at: string;
  read_at: string | null;
}

export async function notificationPreferences(userId: string): Promise<Array<{ event: NotificationEvent; enabled: boolean }>> {
  const result = await pool.query<{ event: NotificationEvent; enabled: boolean }>(
    "SELECT event, enabled FROM user_notification_preferences WHERE user_id = $1",
    [userId],
  );
  const saved = new Map(result.rows.map((row) => [row.event, row.enabled]));
  return notificationEvents.map((event) => ({ event, enabled: saved.get(event) ?? true }));
}

export async function updateNotificationPreferences(user: AuthenticatedUser, enabledEvents: NotificationEvent[]) {
  const enabled = new Set(enabledEvents);
  await inTransaction(async (client) => {
    for (const event of notificationEvents) {
      await client.query(
        `INSERT INTO user_notification_preferences (user_id, event, enabled) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, event) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
        [user.id, event, enabled.has(event)],
      );
    }
  });
  await audit(user.org_id, user.email, "notification_preferences.update", { enabled_events: [...enabled] });
  return notificationPreferences(user.id);
}

export async function listInbox(user: AuthenticatedUser | string, beforeId?: string, limit = 50): Promise<InboxItem[]> {
  const userId = typeof user === "string" ? user : user.id;
  const orgId = typeof user === "string" ? null : user.org_id;
  const sessionId = typeof user === "string" ? null : user.session_id;
  const result = await pool.query<Omit<InboxItem, "created_at" | "read_at"> & { created_at: Date; read_at: Date | null }>(
    `SELECT n.id::text, n.run_id::text, r.org_id::text, n.event, p.name AS project, r.ticket_snapshot->>'ticket_id' AS ticket_id,
            r.ticket_snapshot->>'title' AS ticket_title, n.created_at, n.read_at
     FROM user_notifications n JOIN agent_runs r ON r.id = n.run_id JOIN projects p ON p.id = r.project_id
     JOIN users u ON u.id = n.user_id AND u.is_active
     JOIN team_memberships m ON m.user_id = u.id AND m.org_id = r.org_id AND m.is_active
     WHERE n.user_id = $1 AND r.org_id = COALESCE($4::uuid, u.org_id) AND ($2::bigint IS NULL OR n.id < $2::bigint)
       AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM auth_sessions s WHERE s.id = $5 AND s.user_id = u.id
         AND s.active_org_id = r.org_id AND s.revoked_at IS NULL AND s.expires_at > now()))
     ORDER BY n.id DESC LIMIT $3`,
    [userId, beforeId ?? null, Math.min(Math.max(limit, 1), 100), orgId, sessionId],
  );
  return result.rows.map((row) => ({ ...row, created_at: row.created_at.toISOString(), read_at: row.read_at?.toISOString() ?? null }));
}

export async function unreadInboxCount(user: AuthenticatedUser | string): Promise<number> {
  const userId = typeof user === "string" ? user : user.id;
  const orgId = typeof user === "string" ? null : user.org_id;
  const sessionId = typeof user === "string" ? null : user.session_id;
  const result = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM user_notifications n JOIN agent_runs r ON r.id = n.run_id
     JOIN users u ON u.id = n.user_id AND u.is_active
     JOIN team_memberships m ON m.user_id = u.id AND m.org_id = r.org_id AND m.is_active
     WHERE n.user_id = $1 AND r.org_id = COALESCE($2::uuid, u.org_id) AND n.read_at IS NULL
       AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM auth_sessions s WHERE s.id = $3 AND s.user_id = u.id
         AND s.active_org_id = r.org_id AND s.revoked_at IS NULL AND s.expires_at > now()))`,
    [userId, orgId, sessionId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function markInboxRead(user: AuthenticatedUser, id?: string): Promise<void> {
  await pool.query(
    `UPDATE user_notifications n SET read_at = COALESCE(n.read_at, now())
     FROM agent_runs r, team_memberships m, users u
     WHERE n.run_id = r.id AND r.org_id = $2 AND n.user_id = $1 AND ($3::bigint IS NULL OR n.id = $3::bigint)
       AND m.org_id = r.org_id AND m.user_id = n.user_id AND m.is_active AND u.id = n.user_id AND u.is_active
       AND EXISTS (SELECT 1 FROM auth_sessions s WHERE s.id = $4 AND s.user_id = u.id
         AND s.active_org_id = r.org_id AND s.revoked_at IS NULL AND s.expires_at > now())`,
    [user.id, user.org_id, id ?? null, user.session_id],
  );
}

registerJobHandler("notify_requester", {
  run: async (payload) => {
    if (!payload.delivery_id) return;
    const result = await pool.query<{ email: string }>(
      `SELECT u.email FROM user_notification_deliveries d
       JOIN agent_runs r ON r.id = d.run_id JOIN orgs o ON o.id = r.org_id
       JOIN users u ON u.id = d.user_id AND u.is_active
       JOIN team_memberships m ON m.user_id = u.id AND m.org_id = r.org_id AND m.is_active
       WHERE d.id = $1 AND d.status = 'pending' AND
         (u.id = r.requested_by_id OR (o.personal_owner_id IS NULL AND
           ((d.event = 'fix_prepared' AND m.role IN ('developer', 'super_admin')) OR (d.event = 'fix_ready' AND m.role = 'super_admin'))))`,
      [payload.delivery_id],
    );
    if (!result.rows[0]) {
      await pool.query("UPDATE user_notification_deliveries SET status = 'skipped' WHERE id = $1 AND status = 'pending'", [payload.delivery_id]);
      return;
    }
    await deliverEmail(payload.provider as EmailProvider, result.rows[0].email, buildMessage(payload.data as RunNotificationData));
    await pool.query("UPDATE user_notification_deliveries SET status = 'sent', error = NULL WHERE id = $1", [payload.delivery_id]);
  },
  onAbandoned: async (payload, error) => {
    if (payload.delivery_id) await pool.query("UPDATE user_notification_deliveries SET status = 'failed', error = $2 WHERE id = $1", [payload.delivery_id, error.slice(0, 2000)]);
  },
});

registerJobHandler("notify", {
  run: async (payload) => {
    const channel = await pool.query<{ kind: ChannelKind; target_ciphertext: string }>(
      `SELECT c.kind, c.target_ciphertext FROM notification_channels c
       JOIN notifications n ON n.channel_id = c.id JOIN agent_runs r ON r.id = n.run_id AND r.org_id = c.org_id
       WHERE c.id = $1 AND n.id = $2 AND c.is_enabled AND n.status = 'pending' AND n.event = ANY(c.events)
         AND (c.project_id IS NULL OR c.project_id = r.project_id)`,
      [payload.channel_id, payload.notification_id],
    );
    const row = channel.rows[0];
    if (!row) return;
    await deliver(row.kind, decryptSecret(row.target_ciphertext), buildMessage(payload.data as RunNotificationData));
    await pool.query("UPDATE notifications SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1", [payload.notification_id]);
    await pool.query("UPDATE notification_channels SET last_error = NULL WHERE id = $1", [payload.channel_id]);
  },
  onAbandoned: async (payload, error) => {
    await pool.query("UPDATE notifications SET status = 'failed', error = $2 WHERE id = $1", [payload.notification_id, error.slice(0, 2000)]);
    await pool.query("UPDATE notification_channels SET last_error = 'Delivery failed after retries. Check the destination or reconnect, then send a test.' WHERE id = $1", [payload.channel_id]);
  },
});
