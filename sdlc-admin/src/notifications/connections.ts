import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { randomToken, sha256 } from "../auth/tokens.js";
import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { AppError, badRequest, forbidden, notConfigured, notFound } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import type { AuthenticatedUser } from "../models.js";
import { decryptSecret, encryptSecret } from "../secrets.js";
import type { NotificationEvent } from "./message.js";
import { createChannel } from "./service.js";
import { telegramRequest } from "./telegram.js";

type Provider = "slack" | "telegram";
export interface ConnectionOptions {
  name: string;
  project_id?: string | null;
  events: NotificationEvent[];
}
interface ConnectionRequest {
  id: string;
  org_id: string;
  user_id: string;
  session_id: string;
  provider: Provider;
  options: ConnectionOptions;
  target_ciphertext: string | null;
  destination: string | null;
  expires_at: Date;
}

const slackCallbackPath = "/notification-connections/slack/callback";
const telegramWebhookPath = "/notification-connections/telegram/webhook";

function publicHttps(): boolean {
  const url = new URL(settings.APP_PUBLIC_URL);
  return url.protocol === "https:" && !url.username && !url.password && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

export function notificationConnectionStatus() {
  const slackReason = !settings.SLACK_CLIENT_ID || !settings.SLACK_CLIENT_SECRET
    ? "An administrator must configure the Slack app client ID and secret. You can still paste a webhook URL."
    : !publicHttps() ? "Slack authorization requires a public HTTPS API URL." : null;
  const telegramReason = !settings.TELEGRAM_BOT_TOKEN || !settings.TELEGRAM_WEBHOOK_SECRET
    ? "An administrator must configure the shared Telegram bot and webhook secret."
    : !publicHttps() ? "Telegram pairing requires a public HTTPS API URL." : null;
  return {
    slack: { available: slackReason === null, reason: slackReason },
    telegram: { available: telegramReason === null, reason: telegramReason },
  };
}

async function requestOwner(row: ConnectionRequest, db: Queryable = pool): Promise<AuthenticatedUser> {
  const owner = await db.query<AuthenticatedUser>(
    `SELECT u.id, u.email, u.name, s.id AS session_id, m.org_id, m.role
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     JOIN team_memberships m ON m.user_id = u.id AND m.org_id = s.active_org_id
     WHERE s.id = $1 AND u.id = $2 AND m.org_id = $3 AND u.is_active AND m.is_active
       AND m.role = 'super_admin' AND s.revoked_at IS NULL AND s.expires_at > now()
     FOR SHARE OF s, u, m`,
    [row.session_id, row.user_id, row.org_id],
  );
  if (!owner.rows[0]) throw forbidden("The initiating session or team permissions changed. Start the connection again.");
  return owner.rows[0];
}

export async function startNotificationConnection(user: AuthenticatedUser, provider: Provider, options: ConnectionOptions, fetchImpl?: FetchLike) {
  const status = notificationConnectionStatus()[provider];
  if (!status.available) throw new AppError(503, status.reason!);
  if (options.project_id) {
    const project = await pool.query("SELECT 1 FROM projects WHERE id = $1 AND org_id = $2", [options.project_id, user.org_id]);
    if (!project.rowCount) throw notFound("Project not found");
  }
  let botUsername: string | undefined;
  if (provider === "telegram") {
    const bot = z.object({ is_bot: z.literal(true), username: z.string().regex(/^[A-Za-z0-9_]+$/) })
      .safeParse(await telegramRequest("getMe", undefined, fetchImpl));
    if (!bot.success) throw new AppError(502, "Telegram did not return a valid bot identity.");
    botUsername = bot.data.username;
    const registered = await telegramRequest("setWebhook", {
      url: new URL(telegramWebhookPath, settings.APP_PUBLIC_URL).href,
      secret_token: settings.TELEGRAM_WEBHOOK_SECRET,
      allowed_updates: ["message"],
    }, fetchImpl);
    if (registered !== true) throw new AppError(502, "Telegram did not register the pairing webhook.");
  }
  const token = randomToken(32);
  const row = await inTransaction(async (db) => {
    const owner: ConnectionRequest = {
      id: "", org_id: user.org_id, user_id: user.id, session_id: user.session_id, provider,
      options, target_ciphertext: null, destination: null, expires_at: new Date(),
    };
    await requestOwner(owner, db);
    const result = await db.query<ConnectionRequest>(
      `INSERT INTO notification_connection_requests (org_id, user_id, session_id, provider, token_hash, options)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [user.org_id, user.id, user.session_id, provider, sha256(token), options],
    );
    return result.rows[0];
  });
  const authorize = provider === "slack"
    ? new URL("https://slack.com/oauth/v2/authorize")
    : new URL(`https://t.me/${botUsername}`);
  if (provider === "slack") {
    authorize.search = new URLSearchParams({
      client_id: settings.SLACK_CLIENT_ID!, scope: "incoming-webhook", state: token,
      redirect_uri: new URL(slackCallbackPath, settings.APP_PUBLIC_URL).href,
    }).toString();
  } else authorize.searchParams.set("start", token);
  return { id: row.id, authorize_url: authorize.href, expires_at: row.expires_at.toISOString() };
}

export async function finishSlackConnection(state: string, code?: string, denied = false, fetchImpl?: FetchLike) {
  const consumed = await pool.query<ConnectionRequest>(
    "DELETE FROM notification_connection_requests WHERE token_hash = $1 AND provider = 'slack' AND expires_at > now() RETURNING *",
    [sha256(state)],
  );
  const row = consumed.rows[0];
  if (!row) throw badRequest("This Slack connection link expired or was already used. Start again.");
  await requestOwner(row);
  if (denied || !code) throw badRequest("Slack authorization was cancelled. No connection was added.");
  if (!settings.SLACK_CLIENT_ID || !settings.SLACK_CLIENT_SECRET) throw notConfigured("slack");
  const response = z.object({
    ok: z.literal(true),
    team: z.object({ name: z.string() }).optional(),
    incoming_webhook: z.object({ url: z.string().url(), channel: z.string() }),
  }).safeParse(await requestJson<unknown>("Slack", "authorize notifications", "https://slack.com/api/oauth.v2.access", {
    form: {
      client_id: settings.SLACK_CLIENT_ID, client_secret: settings.SLACK_CLIENT_SECRET, code,
      redirect_uri: new URL(slackCallbackPath, settings.APP_PUBLIC_URL).href,
    }, fetchImpl,
  }));
  if (!response.success) throw new AppError(502, "Slack did not authorize a notification webhook. Check the app permissions and reconnect.");
  const { incoming_webhook: webhook, team } = response.data;
  return inTransaction(async (db) => {
    const user = await requestOwner(row, db);
    return createChannel(user, { ...row.options, kind: "slack", target: webhook.url }, db, {
      method: "slack_oauth", destination: team ? `${team.name} / ${webhook.channel}` : webhook.channel,
    });
  });
}

async function ownedTelegramRequest(user: AuthenticatedUser, id: string, db: Queryable = pool, consume = false) {
  const result = await db.query<ConnectionRequest>(
    `${consume ? "DELETE FROM" : "SELECT * FROM"} notification_connection_requests
     WHERE id = $1 AND org_id = $2 AND user_id = $3 AND session_id = $4 AND provider = 'telegram'
     ${consume ? "AND target_ciphertext IS NOT NULL AND expires_at > now() RETURNING *" : ""}`,
    [id, user.org_id, user.id, user.session_id],
  );
  const row = result.rows[0];
  if (!row) throw notFound("Telegram pairing not found, not ready, or already used.");
  if (row.expires_at.getTime() <= Date.now()) throw badRequest("Telegram pairing expired. Start again.");
  await requestOwner(row, db);
  return row;
}

export async function telegramPairingStatus(user: AuthenticatedUser, id: string) {
  const row = await ownedTelegramRequest(user, id);
  return { state: row.target_ciphertext ? "ready" as const : "waiting" as const, destination: row.destination, expires_at: row.expires_at.toISOString() };
}

export async function confirmTelegramPairing(user: AuthenticatedUser, id: string) {
  return inTransaction(async (db) => {
    const row = await ownedTelegramRequest(user, id, db, true);
    return createChannel(user, { ...row.options, kind: "telegram", target: decryptSecret(row.target_ciphertext!) }, db, {
      method: "telegram_pairing", destination: row.destination!,
    });
  });
}

export async function cancelTelegramPairing(user: AuthenticatedUser, id: string) {
  const result = await pool.query(
    "DELETE FROM notification_connection_requests WHERE id = $1 AND org_id = $2 AND user_id = $3 AND session_id = $4 AND provider = 'telegram' RETURNING id",
    [id, user.org_id, user.id, user.session_id],
  );
  if (!result.rowCount) throw notFound("Telegram pairing not found or already used.");
}

export const telegramUpdateSchema = z.object({
  update_id: z.number().int(),
  message: z.object({
    text: z.string().max(4096).optional(),
    chat: z.object({
      id: z.number().int().safe(),
      type: z.string(),
      first_name: z.string().optional(),
      username: z.string().optional(),
    }),
  }).optional(),
});

export async function receiveTelegramUpdate(secret: string | undefined, update: z.infer<typeof telegramUpdateSchema>, fetchImpl?: FetchLike) {
  const expected = settings.TELEGRAM_WEBHOOK_SECRET;
  if (!expected || !settings.TELEGRAM_BOT_TOKEN) throw notConfigured("telegram");
  if (!secret || Buffer.byteLength(secret) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(secret), Buffer.from(expected))) throw forbidden("Invalid Telegram webhook secret");
  const message = update.message;
  const match = message?.text?.match(/^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{43})$/);
  if (!match || message?.chat.type !== "private" || message.chat.id <= 0) return { ok: true };
  const paired = await pool.query(
    `UPDATE notification_connection_requests SET target_ciphertext = $2, destination = $3
     WHERE token_hash = $1 AND provider = 'telegram' AND expires_at > now() AND target_ciphertext IS NULL RETURNING id`,
    [sha256(match[1]), encryptSecret(String(message.chat.id)),
      (message.chat.username ? `@${message.chat.username}` : message.chat.first_name ?? "Private chat").slice(0, 200)],
  );
  if (paired.rowCount) await telegramRequest("sendMessage", {
    chat_id: message.chat.id,
    text: "Return to SDLC Agent and confirm this chat in the connection dialog. No notifications are enabled until you confirm.",
  }, fetchImpl);
  return { ok: true };
}
