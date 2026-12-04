import { settings, type Settings } from "../config.js";
import type { FetchLike } from "../http.js";
import type { NotificationMessage } from "../notifications/message.js";
import { deliverEmail, type EmailProvider } from "../notifications/senders.js";

export type MailProvider = EmailProvider | "log";

export interface Mail {
  to: string;
  subject: string;
  /** Paragraphs shown above the link. */
  lines: string[];
  action: { label: string; url: string };
  /** Small print below the paragraphs, e.g. "This link expires in 1 hour". */
  note?: string;
}

export interface MailLog {
  info(details: object, message: string): void;
  warn(details: object, message: string): void;
}

/** MAIL_PROVIDER when set, otherwise the first fully configured sender, otherwise "log". */
export function mailProvider(config: Partial<Settings> = settings): MailProvider {
  if (config.MAIL_PROVIDER) return config.MAIL_PROVIDER;
  if (config.OUTLOOK_TENANT_ID && config.OUTLOOK_CLIENT_ID && config.OUTLOOK_CLIENT_SECRET && config.OUTLOOK_SENDER) return "outlook";
  if (config.GMAIL_CLIENT_ID && config.GMAIL_CLIENT_SECRET && config.GMAIL_REFRESH_TOKEN && config.GMAIL_SENDER) return "gmail";
  if (config.RESEND_API_KEY && config.RESEND_FROM_EMAIL) return "resend";
  return "log";
}

export function toMessage(mail: Mail): NotificationMessage {
  return {
    subject: mail.subject,
    lines: [...mail.lines, ...(mail.note ? ["", mail.note] : [])],
    sections: [],
    links: [{ title: mail.action.label, url: mail.action.url }],
  };
}

/** Sends a transactional email; in "log" mode a development API writes it to the log so the link can be opened. */
export async function sendMail(mail: Mail, log: MailLog, provider = mailProvider(), fetchImpl?: FetchLike): Promise<void> {
  if (provider === "log") {
    if (settings.ENVIRONMENT === "development") {
      log.info({ mail: { to: mail.to, subject: mail.subject, link: mail.action.url } }, `Email not sent (mail provider "log"): ${mail.subject} -> ${mail.action.url}`);
    } else {
      log.warn({ mail: { to: mail.to, subject: mail.subject } }, "Email not sent: no mail provider is configured (mail.provider, outlook, gmail or resend)");
    }
    return;
  }
  await deliverEmail(provider, mail.to, toMessage(mail), fetchImpl);
}
