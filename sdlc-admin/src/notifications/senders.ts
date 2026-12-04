import nodemailer from "nodemailer";
import { settings } from "../config.js";
import { badRequest, notConfigured } from "../errors.js";
import { requestJson, send, type FetchLike } from "../http.js";
import { toHtml, toText, type NotificationMessage } from "./message.js";
import { sendTelegram } from "./telegram.js";

export const channelKinds = ["slack", "teams", "telegram", "outlook", "gmail", "resend"] as const;
export type ChannelKind = (typeof channelKinds)[number];
export type EmailProvider = "outlook" | "gmail" | "resend";

export interface ResendSmtpOptions {
  host: "smtp.resend.com";
  port: 465;
  secure: true;
  auth: { user: "resend"; pass: string };
}

export interface ResendMailOptions {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
}

export interface ResendTransport {
  sendMail(message: ResendMailOptions): Promise<unknown>;
  close(): void;
}

export type ResendTransportFactory = (options: ResendSmtpOptions) => ResendTransport;

const teamsHosts = [".webhook.office.com", ".logic.azure.com", ".powerplatform.com", ".powerautomate.com"];

/** Validates a channel target: an https webhook on the provider's own domain, or a list of email addresses. */
export function validateTarget(kind: ChannelKind, target: string): string {
  if (kind === "telegram") {
    if (!/^[1-9]\d{0,15}$/.test(target.trim())) throw badRequest("Connect a private Telegram chat using the bot pairing flow.");
    return target.trim();
  }
  if (kind === "outlook" || kind === "gmail" || kind === "resend") {
    const emails = target.split(/[;,\s]+/).map((item) => item.trim().toLowerCase()).filter(Boolean);
    if (!emails.length || emails.length > 50 || emails.some((email) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) {
      throw badRequest("target must be 1-50 comma-separated email addresses");
    }
    return emails.join(",");
  }
  let url: URL;
  try {
    url = new URL(target.trim());
  } catch {
    throw badRequest("target must be the channel's incoming webhook URL");
  }
  const host = url.hostname.toLowerCase();
  const allowed = kind === "slack" ? host === "hooks.slack.com" : teamsHosts.some((suffix) => host.endsWith(suffix));
  if (url.protocol !== "https:" || !allowed || url.username || url.password || (url.port && url.port !== "443")) {
    throw badRequest(kind === "slack"
      ? "Slack target must be an https://hooks.slack.com/... incoming webhook URL"
      : "Teams target must be a Teams Workflows (Power Automate) webhook URL");
  }
  return url.toString();
}

async function sendSlack(webhook: string, message: NotificationMessage, fetchImpl?: FetchLike) {
  const blocks = [
    { type: "header", text: { type: "plain_text", text: message.subject.slice(0, 150) } },
    { type: "section", text: { type: "mrkdwn", text: message.lines.join("\n").slice(0, 2900) || " " } },
    ...message.sections.map((section) => ({
      type: "section",
      text: { type: "mrkdwn", text: `*${section.title}*\n\`\`\`${section.items.join("\n").slice(0, 2800)}\`\`\`` },
    })),
    { type: "actions", elements: message.links.map((link) => ({ type: "button", text: { type: "plain_text", text: link.title }, url: link.url })) },
  ];
  await send("Slack", webhook, { json: { text: message.subject, blocks }, fetchImpl });
}

async function sendTeams(webhook: string, message: NotificationMessage, fetchImpl?: FetchLike) {
  const card = {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    type: "AdaptiveCard",
    version: "1.4",
    body: [
      { type: "TextBlock", text: message.subject, weight: "Bolder", size: "Medium", wrap: true },
      ...message.lines.filter(Boolean).map((line) => ({ type: "TextBlock", text: line, wrap: true, spacing: "Small" })),
      ...message.sections.flatMap((section) => [
        { type: "TextBlock", text: section.title, weight: "Bolder", spacing: "Medium", wrap: true },
        { type: "TextBlock", text: section.items.join("\n\n"), fontType: "Monospace", wrap: true },
      ]),
    ],
    actions: message.links.map((link) => ({ type: "Action.OpenUrl", title: link.title, url: link.url })),
  };
  await send("Microsoft Teams", webhook, {
    json: { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: card }] },
    fetchImpl,
  });
}

/** Outlook mail through Microsoft Graph with app-only (client credentials) Mail.Send permission. */
async function sendOutlook(recipients: string[], message: NotificationMessage, fetchImpl?: FetchLike) {
  const { OUTLOOK_TENANT_ID: tenant, OUTLOOK_CLIENT_ID: clientId, OUTLOOK_CLIENT_SECRET: secret, OUTLOOK_SENDER: sender } = settings;
  if (!tenant || !clientId || !secret || !sender) throw notConfigured("outlook.tenant_id / client_id / client_secret / sender");
  const token = await requestJson<{ access_token: string }>("Microsoft Entra ID", "get a Graph token",
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      form: { grant_type: "client_credentials", client_id: clientId, client_secret: secret, scope: "https://graph.microsoft.com/.default" },
      fetchImpl,
    });
  await send("Microsoft Graph", `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}/sendMail`, {
    headers: { Authorization: `Bearer ${token.access_token}` },
    json: {
      message: {
        subject: message.subject,
        body: { contentType: "HTML", content: toHtml(message) },
        toRecipients: recipients.map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: false,
    },
    fetchImpl,
  });
}

function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value).toString("base64")}?=`;
}

/** Gmail through the Gmail API, using a refresh token for the sending mailbox (gmail.send scope). */
async function sendGmail(recipients: string[], message: NotificationMessage, fetchImpl?: FetchLike) {
  const { GMAIL_CLIENT_ID: clientId, GMAIL_CLIENT_SECRET: secret, GMAIL_REFRESH_TOKEN: refreshToken, GMAIL_SENDER: sender } = settings;
  if (!clientId || !secret || !refreshToken || !sender) throw notConfigured("gmail.client_id / client_secret / refresh_token / sender");
  const token = await requestJson<{ access_token: string }>("Google", "get a Gmail token", "https://oauth2.googleapis.com/token", {
    form: { grant_type: "refresh_token", client_id: clientId, client_secret: secret, refresh_token: refreshToken },
    fetchImpl,
  });
  const boundary = `sdlc-${Date.now().toString(36)}`;
  const mime = [
    `From: ${sender}`,
    `To: ${recipients.join(", ")}`,
    `Subject: ${encodeHeader(message.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(toText(message)).toString("base64"),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(toHtml(message)).toString("base64"),
    `--${boundary}--`,
  ].join("\r\n");
  await send("Gmail", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    headers: { Authorization: `Bearer ${token.access_token}` },
    json: { raw: Buffer.from(mime).toString("base64url") },
    fetchImpl,
  });
}

export async function sendResend(
  recipients: string[],
  message: NotificationMessage,
  transportFactory: ResendTransportFactory = (options) => nodemailer.createTransport(options),
): Promise<void> {
  const apiKey = settings.RESEND_API_KEY?.trim();
  const from = settings.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) throw notConfigured("resend.api_key / from_email");
  const transport = transportFactory({
    host: "smtp.resend.com",
    port: 465,
    secure: true,
    auth: { user: "resend", pass: apiKey },
  });
  try {
    await transport.sendMail({
      from,
      to: recipients,
      subject: message.subject,
      text: toText(message),
      html: toHtml(message),
    });
  } finally {
    transport.close();
  }
}

export async function deliverEmail(
  provider: EmailProvider,
  target: string,
  message: NotificationMessage,
  fetchImpl?: FetchLike,
): Promise<void> {
  const recipients = target.split(",").filter(Boolean);
  if (provider === "resend") return sendResend(recipients, message);
  if (provider === "outlook") return sendOutlook(recipients, message, fetchImpl);
  return sendGmail(recipients, message, fetchImpl);
}

export async function deliver(kind: ChannelKind, target: string, message: NotificationMessage, fetchImpl?: FetchLike): Promise<void> {
  if (kind === "slack") return sendSlack(target, message, fetchImpl);
  if (kind === "teams") return sendTeams(target, message, fetchImpl);
  if (kind === "telegram") return sendTelegram(validateTarget(kind, target), message, fetchImpl);
  return deliverEmail(kind, target, message, fetchImpl);
}
