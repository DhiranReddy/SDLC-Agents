import { pool } from "../db.js";
import { AppError, notFound } from "../errors.js";
import type { FetchLike } from "../http.js";
import type { AuthenticatedUser } from "../models.js";
import { findProjectByName, getProjectSummary, ticketClientFor, type IntegrationRow } from "../projects.js";
import { normalizeTicketReference, type TicketDetails, type WorkItemDetails } from "./common.js";

export interface StoredTicket {
  id: string;
  project_id: string;
  project_name: string;
  details: TicketDetails;
  fetched_at: string;
}

interface IntegrationWithProject extends IntegrationRow {
  project_id: string;
  project_name: string;
}

/**
 * Picks the ticket system for a ticket id. With a project, its integration is used. Without one,
 * a Jira key prefix (BUG-7325) selects the matching project; otherwise there must be exactly one.
 */
async function resolveIntegration(orgId: string, ticketId: string, projectHint?: string | null): Promise<{ integration: IntegrationWithProject; reference: string }> {
  const all = await pool.query<IntegrationWithProject>(
    `SELECT t.id, t.provider, t.connection_id, t.site_url, t.cloud_id, t.project_key, t.acceptance_criteria_field,
            p.id AS project_id, p.name AS project_name
     FROM ticket_integrations t JOIN projects p ON p.id = t.project_id WHERE t.org_id = $1`,
    [orgId],
  );
  if (!all.rows.length) throw new AppError(412, "No ticket system is connected yet; connect Jira or Azure Boards to a project first");
  const reference = normalizeTicketReference(ticketId, all.rows.filter((row) => row.provider === "jira").map((row) => row.project_key));
  if (projectHint) {
    const project = /^[0-9a-f-]{36}$/i.test(projectHint)
      ? await getProjectSummary(orgId, projectHint)
      : await findProjectByName(orgId, projectHint);
    const integration = all.rows.find((row) => row.project_id === project.id);
    if (!integration) throw new AppError(412, `Project "${project.name}" has no ticket system connected`);
    return { integration, reference };
  }
  const prefix = /^([A-Za-z][A-Za-z0-9_]*)-\d+$/.exec(reference)?.[1]?.toUpperCase();
  const candidates = prefix
    ? all.rows.filter((row) => row.provider === "jira" && row.project_key.toUpperCase() === prefix)
    : all.rows;
  if (candidates.length === 1) return { integration: candidates[0], reference };
  if (!candidates.length) throw notFound(`No connected Jira project uses the key ${prefix}`);
  throw new AppError(409, `Ticket ${ticketId} could belong to several projects (${candidates.map((row) => row.project_name).join(", ")}); say which project`);
}

/** Reads the ticket live from Jira / Azure Boards and stores the latest snapshot. */
export async function fetchTicket(
  user: AuthenticatedUser,
  ticketId: string,
  projectHint?: string | null,
  fetchImpl?: FetchLike,
): Promise<StoredTicket> {
  const { integration, reference } = await resolveIntegration(user.org_id, ticketId, projectHint);
  const client = await ticketClientFor(integration, fetchImpl);
  const details = await client.getTicket(reference);
  const saved = await pool.query<{ id: string; fetched_at: Date }>(
    `INSERT INTO tickets (org_id, project_id, integration_id, external_id, title, status, details, fetched_by_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (integration_id, external_id) DO UPDATE SET title = EXCLUDED.title, status = EXCLUDED.status,
       details = EXCLUDED.details, fetched_by_id = EXCLUDED.fetched_by_id, fetched_at = now()
     RETURNING id, fetched_at`,
    [user.org_id, integration.project_id, integration.id, details.ticket_id, details.title, details.status, JSON.stringify(details), user.id],
  );
  return {
    id: saved.rows[0].id,
    project_id: integration.project_id,
    project_name: integration.project_name,
    details,
    fetched_at: saved.rows[0].fetched_at.toISOString(),
  };
}

export async function getStoredTicket(orgId: string, ticketRowId: string): Promise<StoredTicket> {
  const result = await pool.query<{ id: string; project_id: string; project_name: string; details: TicketDetails; fetched_at: Date }>(
    `SELECT t.id, t.project_id, p.name AS project_name, t.details, t.fetched_at
     FROM tickets t JOIN projects p ON p.id = t.project_id WHERE t.id = $1 AND t.org_id = $2`,
    [ticketRowId, orgId],
  );
  const row = result.rows[0];
  if (!row) throw notFound("Ticket not found");
  return { ...row, fetched_at: row.fetched_at.toISOString() };
}

/** Short, model-friendly rendering of a ticket (the full metadata stays available as JSON). */
export function ticketBrief(details: WorkItemDetails): string {
  const lines = [
    `${details.provider === "user_request" ? "User request" : details.ticket_id}: ${details.title}`,
    [details.type, details.status, details.priority && `priority ${details.priority}`, details.severity && `severity ${details.severity}`]
      .filter(Boolean).join(" | "),
    details.url ?? "",
    "",
    "Description:",
    details.description ?? "(none)",
    "",
    "Acceptance criteria:",
    details.acceptance_criteria ?? "(none provided)",
  ];
  if (details.steps_to_reproduce) lines.push("", "Steps to reproduce:", details.steps_to_reproduce);
  if (details.comments.length) {
    lines.push("", "Comments:", ...details.comments.slice(-10).map((comment) => `- ${comment.author ?? "someone"}: ${comment.body.slice(0, 1500)}`));
  }
  if (details.attachments.length) lines.push("", `Attachments: ${details.attachments.map((file) => file.name).join(", ")}`);
  return lines.join("\n");
}
