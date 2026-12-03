import { AppError, badRequest, notFound } from "../errors.js";
import { requestJson, send, type FetchLike } from "../http.js";
import {
  displayName,
  download,
  escapeHtml,
  htmlToText,
  type TicketAttachment,
  type TicketClient,
  type TicketConnection,
  type TicketDetails,
} from "./common.js";

const API_VERSION = "7.1";
const COMMENTS_API_VERSION = "7.1-preview.4";
const DEFAULT_ACCEPTANCE_CRITERIA = "Microsoft.VSTS.Common.AcceptanceCriteria";

interface WorkItem {
  id: number;
  fields?: Record<string, unknown>;
  relations?: Array<{ rel?: string; url?: string; attributes?: { name?: string; resourceSize?: number } }>;
  _links?: { html?: { href?: string } };
}

function text(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return typeof value === "object" ? displayName(value) : String(value);
}

/** Azure Boards through the Azure DevOps REST API with a Microsoft Entra ID OAuth token. */
export class AzureBoardsClient implements TicketClient {
  private readonly projectBase: string;

  constructor(
    private readonly connection: TicketConnection,
    private readonly fetchImpl?: FetchLike,
  ) {
    this.projectBase = `${connection.api_base}/${encodeURIComponent(connection.project_key)}`;
  }

  private request<T>(url: string, action: string, json?: unknown): Promise<T> {
    return requestJson<T>("Azure Boards", action, url, {
      headers: { Authorization: `Bearer ${this.connection.token}` },
      json,
      fetchImpl: this.fetchImpl,
    });
  }

  async verify(): Promise<{ project_name: string }> {
    const name = this.connection.project_key;
    const project = await this.request<{ name?: string }>(
      `${this.connection.api_base}/_apis/projects/${encodeURIComponent(name)}?api-version=${API_VERSION}`,
      `access Azure DevOps project ${name}`,
    );
    return { project_name: project.name ?? name };
  }

  private workItemId(ticketId: string): string {
    const id = ticketId.trim().replace(/^#/, "");
    if (!/^\d+$/.test(id)) throw badRequest(`"${ticketId}" is not an Azure Boards work item id; use the number, e.g. 7325`);
    return id;
  }

  async getTicket(ticketId: string): Promise<TicketDetails> {
    const id = this.workItemId(ticketId);
    const item = await this.request<WorkItem>(`${this.projectBase}/_apis/wit/workitems/${id}?$expand=all&api-version=${API_VERSION}`, `read work item ${id}`);
    const fields = item.fields ?? {};
    if (text(fields["System.TeamProject"])?.toLowerCase() !== this.connection.project_key.toLowerCase()) {
      throw notFound(`Work item ${id} is not in the connected project ${this.connection.project_key}`);
    }
    const comments = await this.request<{ comments?: Array<{ text?: string; createdBy?: unknown; createdDate?: string }> }>(
      `${this.projectBase}/_apis/wit/workItems/${id}/comments?api-version=${COMMENTS_API_VERSION}`,
      `read comments of work item ${id}`,
    );
    const relations = item.relations ?? [];
    const tags = text(fields["System.Tags"]);

    return {
      provider: "azure_boards",
      ticket_id: String(item.id ?? id),
      url: item._links?.html?.href ?? `${this.projectBase}/_workitems/edit/${id}`,
      title: text(fields["System.Title"]) ?? "",
      type: text(fields["System.WorkItemType"]),
      status: text(fields["System.State"]),
      priority: text(fields["Microsoft.VSTS.Common.Priority"]),
      severity: text(fields["Microsoft.VSTS.Common.Severity"]),
      assignee: text(fields["System.AssignedTo"]),
      reporter: text(fields["System.CreatedBy"]),
      labels: tags
        ? tags
            .split(";")
            .map((tag) => tag.trim())
            .filter(Boolean)
        : [],
      created_at: text(fields["System.CreatedDate"]),
      updated_at: text(fields["System.ChangedDate"]),
      description: htmlToText(fields["System.Description"]),
      acceptance_criteria: htmlToText(fields[this.connection.acceptance_criteria_field ?? DEFAULT_ACCEPTANCE_CRITERIA]),
      steps_to_reproduce: htmlToText(fields["Microsoft.VSTS.TCM.ReproSteps"]),
      comments: (comments.comments ?? []).map((comment) => ({
        author: displayName(comment.createdBy),
        created_at: comment.createdDate ?? null,
        body: htmlToText(comment.text) ?? "",
      })),
      attachments: relations
        .filter((relation) => relation.rel === "AttachedFile")
        .map((relation) => ({
          id: /attachments\/([0-9a-f-]+)/i.exec(relation.url ?? "")?.[1] ?? "",
          name: relation.attributes?.name ?? "attachment",
          url: relation.url ?? "",
          size: relation.attributes?.resourceSize ?? null,
          mime_type: null,
        })),
      related: relations
        .filter((relation) => relation.rel !== "AttachedFile")
        .map((relation) => ({
          relation: relation.attributes?.name ?? relation.rel ?? "related",
          id: /\/workItems\/(\d+)$/i.exec(relation.url ?? "")?.[1] ?? null,
          url: relation.url ?? null,
        })),
      raw: { fields, relations },
    };
  }

  async addComment(ticketId: string, comment: string): Promise<void> {
    const id = this.workItemId(ticketId);
    const html = comment
      .split(/\n{2,}/)
      .filter((part) => part.trim())
      .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br/>")}</p>`)
      .join("");
    await this.request(`${this.projectBase}/_apis/wit/workItems/${id}/comments?api-version=${COMMENTS_API_VERSION}`, `comment on work item ${id}`, {
      text: html,
    });
  }

  async setStatus(ticketId: string, status: string): Promise<void> {
    const id = this.workItemId(ticketId);
    const url = `${this.projectBase}/_apis/wit/workitems/${id}?api-version=${API_VERSION}`;
    await send("Azure Boards", url, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${this.connection.token}` },
      contentType: "application/json-patch+json",
      json: [{ op: "add", path: "/fields/System.State", value: status.trim() }],
      fetchImpl: this.fetchImpl,
    });
  }

  async downloadAttachment(attachment: TicketAttachment, maxBytes: number) {
    // The OAuth token is only ever sent to the connected organization.
    if (!attachment.url.startsWith(`${this.connection.api_base}/`)) throw new AppError(400, "Attachment is not in the connected organization");
    return download("Azure Boards", attachment.url, this.connection.token, maxBytes, this.fetchImpl);
  }
}
