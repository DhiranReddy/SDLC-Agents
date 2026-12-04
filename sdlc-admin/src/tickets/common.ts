import { createHash } from "node:crypto";
import { AppError } from "../errors.js";
import { send, type FetchLike } from "../http.js";

export const ticketProviders = ["jira", "azure_boards"] as const;
export type TicketProvider = (typeof ticketProviders)[number];
export const userRequestKinds = ["bug", "feature", "enhancement", "task"] as const;
export type UserRequestKind = (typeof userRequestKinds)[number];

/** Spaced references in prose must use a connected Jira key, not arbitrary words followed by numbers. */
export function normalizeTicketReference(value: string, jiraKeys: readonly string[] = []): string {
  const text = value.trim();
  const references = new Set<string>();
  const collect = (pattern: RegExp) => {
    for (const match of text.matchAll(pattern)) references.add(`${match[1].toUpperCase()}-${match[2]}`);
  };
  collect(/(?<![A-Z0-9_-])([A-Z][A-Z0-9_]*)\s*[-\u2010-\u2015]\s*(\d+)(?![A-Z0-9_-])/gi);
  for (const key of jiraKeys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    collect(new RegExp(`(?<![A-Z0-9_-])(${escaped})\\s+#?\\s*(\\d+)(?![A-Z0-9_-])`, "gi"));
  }
  const numbers = [...text.matchAll(/\b(?:ticket|issue|work\s+item)\s+(?:number\s+|#\s*)?(\d+)(?![A-Z0-9_-])/gi)]
    .map((match) => match[1]);
  for (const number of numbers) {
    if (![...references].some((reference) => reference.endsWith(`-${number}`))) references.add(number);
  }
  if (references.size > 1) throw new AppError(409, "Several ticket references were provided; choose one ticket to work on.");
  return references.values().next().value ?? text.replace(/^#\s*(?=\d+$)/, "");
}

export interface UserRequest {
  title: string;
  description: string;
  kind: UserRequestKind;
  acceptance_criteria?: string[];
}

export interface TicketConnection {
  provider: TicketProvider;
  /** REST base: https://api.atlassian.com/ex/jira/<cloudId>, or https://dev.azure.com/<organization>. */
  api_base: string;
  /** Human-facing site used for links: https://<site>.atlassian.net, or https://dev.azure.com/<organization>. */
  site_url: string;
  /** Jira project key, or Azure DevOps project name. */
  project_key: string;
  /** OAuth access token. */
  token: string;
  acceptance_criteria_field: string | null;
}

export interface TicketAttachment {
  id: string;
  name: string;
  url: string;
  size: number | null;
  mime_type: string | null;
}

export interface TicketDetails {
  provider: TicketProvider;
  ticket_id: string;
  url: string | null;
  title: string;
  type: string | null;
  status: string | null;
  priority: string | null;
  severity: string | null;
  assignee: string | null;
  reporter: string | null;
  labels: string[];
  created_at: string | null;
  updated_at: string | null;
  description: string | null;
  acceptance_criteria: string | null;
  steps_to_reproduce: string | null;
  comments: Array<{ author: string | null; created_at: string | null; body: string }>;
  attachments: TicketAttachment[];
  related: Array<{ relation: string; id: string | null; url: string | null }>;
  /** Everything the provider returned for the ticket, unmodified. */
  raw: Record<string, unknown>;
}

export interface UserRequestDetails extends Omit<TicketDetails, "provider"> {
  provider: "user_request";
}

export type WorkItemDetails = TicketDetails | UserRequestDetails;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function ticketFingerprint(ticket: TicketDetails): string {
  return createHash("sha256").update(stable(ticket)).digest("hex");
}

export class TicketSnapshotChangedError extends AppError {
  constructor(readonly ticket: TicketDetails) {
    super(409, "Ticket content changed after approval review; the proposal is stale and must be reviewed again");
  }
}

export function createUserRequestDetails(request: UserRequest, id: string): UserRequestDetails {
  return {
    provider: "user_request",
    ticket_id: id,
    url: null,
    title: request.title,
    type: request.kind,
    status: null,
    priority: null,
    severity: null,
    assignee: null,
    reporter: null,
    labels: [],
    created_at: null,
    updated_at: null,
    description: request.description,
    acceptance_criteria: request.acceptance_criteria?.join("\n") ?? null,
    steps_to_reproduce: null,
    comments: [],
    attachments: [],
    related: [],
    raw: {},
  };
}

export interface TicketClient {
  verify(): Promise<{ project_name: string }>;
  getTicket(ticketId: string): Promise<TicketDetails>;
  /** Plain-text comment; rendered as paragraphs on the ticket. */
  addComment(ticketId: string, text: string): Promise<void>;
  /** Moves the ticket/work item to an existing provider state. */
  setStatus(ticketId: string, status: string): Promise<void>;
  downloadAttachment(attachment: TicketAttachment, maxBytes: number): Promise<{ data: Buffer; mime_type: string }>;
}

export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function imageMimeType(attachment: Pick<TicketAttachment, "mime_type" | "name">): string | null {
  if (attachment.mime_type && IMAGE_TYPES.has(attachment.mime_type)) return attachment.mime_type;
  const extension = /\.(png|jpe?g|gif|webp)$/i.exec(attachment.name)?.[1]?.toLowerCase();
  if (!extension) return null;
  return extension === "jpg" || extension === "jpeg" ? "image/jpeg" : `image/${extension}`;
}

export async function readLimited(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new AppError(413, `Attachment exceeds ${Math.round(maxBytes / 1_048_576)} MB`);
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new AppError(413, `Attachment exceeds ${Math.round(maxBytes / 1_048_576)} MB`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function download(service: string, url: string, token: string, maxBytes: number, fetchImpl?: FetchLike) {
  const response = await send(service, url, { headers: { Authorization: `Bearer ${token}`, Accept: "*/*" }, fetchImpl, timeoutMs: 60_000 });
  return {
    data: await readLimited(response, maxBytes),
    mime_type: response.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream",
  };
}

const entities: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

function tidy(text: string): string | null {
  const result = text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return result || null;
}

export function htmlToText(html: unknown): string | null {
  if (typeof html !== "string" || !html.trim()) return null;
  const text = html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n- ")
    .replace(/<\/\s*(p|div|h[1-6]|li|tr|ul|ol|table|pre|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&(nbsp|lt|gt|quot|apos|amp);/g, (_, name: string) => entities[name]);
  return tidy(text);
}

/** Plain text from Atlassian Document Format (Jira Cloud rich text). Strings are returned as-is. */
export function adfToText(node: unknown): string | null {
  if (typeof node === "string") return tidy(node);
  const blocks = new Set(["paragraph", "heading", "blockquote", "codeBlock", "bulletList", "orderedList", "rule", "table", "tableRow", "panel"]);
  const walk = (value: unknown): string => {
    if (!value || typeof value !== "object") return "";
    const item = value as { type?: string; text?: string; content?: unknown[]; attrs?: { text?: string } };
    if (item.type === "text") return item.text ?? "";
    if (item.type === "hardBreak") return "\n";
    if (item.type === "mention") return item.attrs?.text ?? "";
    const inner = Array.isArray(item.content) ? item.content.map(walk).join("") : "";
    if (item.type === "listItem") return `- ${inner.trim()}\n`;
    if (item.type === "tableCell" || item.type === "tableHeader") return `${inner.trim()} | `;
    return item.type && blocks.has(item.type) ? `${inner}\n` : inner;
  };
  return node && typeof node === "object" ? tidy(walk(node)) : null;
}

export function displayName(value: unknown): string | null {
  if (!value || typeof value !== "object") return typeof value === "string" ? value : null;
  const person = value as { displayName?: string; emailAddress?: string; uniqueName?: string };
  return person.displayName ?? person.emailAddress ?? person.uniqueName ?? null;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
