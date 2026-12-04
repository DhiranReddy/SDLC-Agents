import { AppError, badRequest, notFound } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import { adfToText, displayName, download, htmlToText, normalizeTicketReference, type TicketAttachment, type TicketClient, type TicketConnection, type TicketDetails } from "./common.js";

type Fields = Record<string, unknown>;

interface JiraIssue {
  key: string;
  fields?: Fields;
  renderedFields?: Fields;
  names?: Record<string, string>;
}

function scalarText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(scalarText).filter(Boolean).join(", ") || null;
  if (typeof value === "object") {
    const option = value as { value?: unknown; name?: unknown; displayName?: unknown };
    return scalarText(option.value ?? option.name ?? option.displayName);
  }
  return null;
}

/** Jira Cloud through the Atlassian OAuth 2.0 (3LO) gateway: https://api.atlassian.com/ex/jira/<cloudId>. */
export class JiraClient implements TicketClient {
  constructor(
    private readonly connection: TicketConnection,
    private readonly fetchImpl?: FetchLike,
  ) {}

  private request<T>(path: string, action: string, json?: unknown): Promise<T> {
    return requestJson<T>("Jira", action, `${this.connection.api_base}${path}`, {
      headers: { Authorization: `Bearer ${this.connection.token}` },
      json,
      fetchImpl: this.fetchImpl,
    });
  }

  async verify(): Promise<{ project_name: string }> {
    const key = this.connection.project_key;
    const project = await this.request<{ name?: string }>(`/rest/api/3/project/${encodeURIComponent(key)}`, `access Jira project ${key}`);
    return { project_name: project.name ?? key };
  }

  /** Accepts canonical, spaced or natural-language references; bare numbers use the connected project key. */
  issueKey(ticketId: string): string {
    const projectKey = this.connection.project_key.toUpperCase();
    const value = normalizeTicketReference(ticketId, [projectKey]).toUpperCase();
    const key = /^\d+$/.test(value) ? `${projectKey}-${value}` : value;
    const match = /^([A-Z][A-Z0-9_]*)-(\d+)$/.exec(key);
    if (!match) throw badRequest(`"${ticketId}" is not a Jira issue key such as ${projectKey}-123`);
    if (match[1] !== projectKey) throw notFound(`Issue ${key} is not in the connected Jira project ${projectKey}`);
    return key;
  }

  async getTicket(ticketId: string): Promise<TicketDetails> {
    const key = this.issueKey(ticketId);
    const issue = await this.request<JiraIssue>(
      `/rest/api/3/issue/${encodeURIComponent(key)}?expand=names,renderedFields&fields=*all`,
      `read Jira issue ${key}`,
    );
    const fields = issue.fields ?? {};
    const rendered = issue.renderedFields ?? {};
    const names = issue.names ?? {};
    const fieldNamed = (pattern: RegExp) => Object.keys(names).find((id) => pattern.test(names[id] ?? ""));
    const richText = (id: string | null | undefined) => (id ? (htmlToText(rendered[id]) ?? adfToText(fields[id]) ?? scalarText(fields[id])) : null);
    const browse = (issueKey: string) => `${this.connection.site_url}/browse/${issueKey}`;

    const commentField = fields.comment as { comments?: Array<{ author?: unknown; created?: string; body?: unknown }> } | undefined;
    const renderedComments = (rendered.comment as { comments?: Array<{ body?: unknown }> } | undefined)?.comments ?? [];
    const attachments = (fields.attachment as Array<{ id?: string; filename?: string; content?: string; size?: number; mimeType?: string }> | undefined) ?? [];
    const links =
      (fields.issuelinks as
        | Array<{
            type?: { inward?: string; outward?: string };
            inwardIssue?: { key?: string };
            outwardIssue?: { key?: string };
          }>
        | undefined) ?? [];
    const parent = (fields.parent as { key?: string } | undefined)?.key;
    const subtasks = (fields.subtasks as Array<{ key?: string }> | undefined) ?? [];

    return {
      provider: "jira",
      ticket_id: issue.key ?? key,
      url: browse(issue.key ?? key),
      title: scalarText(fields.summary) ?? "",
      type: scalarText(fields.issuetype),
      status: scalarText(fields.status),
      priority: scalarText(fields.priority),
      severity: scalarText(fields[fieldNamed(/^severity$/i) ?? ""]),
      assignee: displayName(fields.assignee),
      reporter: displayName(fields.reporter),
      labels: Array.isArray(fields.labels) ? fields.labels.map(String) : [],
      created_at: scalarText(fields.created),
      updated_at: scalarText(fields.updated),
      description: richText("description"),
      acceptance_criteria: richText(this.connection.acceptance_criteria_field ?? fieldNamed(/acceptance criteria/i)),
      steps_to_reproduce: richText(fieldNamed(/steps to reproduce|repro steps/i)),
      comments: (commentField?.comments ?? []).map((comment, index) => ({
        author: displayName(comment.author),
        created_at: comment.created ?? null,
        body: htmlToText(renderedComments[index]?.body) ?? adfToText(comment.body) ?? "",
      })),
      attachments: attachments.map((file) => ({
        id: String(file.id ?? ""),
        name: file.filename ?? "attachment",
        url: file.content ?? "",
        size: file.size ?? null,
        mime_type: file.mimeType ?? null,
      })),
      related: [
        ...links.map((link) => {
          const other = link.outwardIssue?.key ?? link.inwardIssue?.key ?? null;
          return {
            relation: (link.outwardIssue ? link.type?.outward : link.type?.inward) ?? "relates to",
            id: other,
            url: other ? browse(other) : null,
          };
        }),
        ...(parent ? [{ relation: "parent", id: parent, url: browse(parent) }] : []),
        ...subtasks.filter((task) => task.key).map((task) => ({ relation: "subtask", id: task.key ?? null, url: browse(task.key ?? "") })),
      ],
      raw: { fields, names },
    };
  }

  async addComment(ticketId: string, text: string): Promise<void> {
    const key = this.issueKey(ticketId);
    const body = {
      type: "doc",
      version: 1,
      content: text
        .split(/\n{2,}/)
        .filter((part) => part.trim())
        .map((paragraph) => ({
          type: "paragraph",
          content: paragraph.split("\n").flatMap((line, index) => [...(index ? [{ type: "hardBreak" }] : []), ...(line ? [{ type: "text", text: line }] : [])]),
        })),
    };
    await this.request(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, `comment on ${key}`, { body });
  }

  async setStatus(ticketId: string, status: string): Promise<void> {
    const key = this.issueKey(ticketId);
    const transitions = await this.request<{ transitions?: Array<{ id?: string; name?: string }> }>(
      `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
      `read available transitions for ${key}`,
    );
    const match = transitions.transitions?.find((item) => item.id && item.name?.trim().toLowerCase() === status.trim().toLowerCase());
    if (!match?.id) {
      throw new AppError(409, `Jira issue ${key} has no available transition named "${status}"`);
    }
    await this.request(`/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, `transition ${key} to ${match.name}`, {
      transition: { id: match.id },
    });
  }

  async downloadAttachment(attachment: TicketAttachment, maxBytes: number) {
    if (!/^\d+$/.test(attachment.id)) throw new AppError(400, "Unknown Jira attachment");
    // Site URLs (<site>.atlassian.net) do not accept OAuth tokens; attachments go through the gateway.
    return download("Jira", `${this.connection.api_base}/rest/api/3/attachment/content/${attachment.id}`, this.connection.token, maxBytes, this.fetchImpl);
  }
}
