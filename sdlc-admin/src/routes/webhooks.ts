import type { FastifyInstance } from "fastify";
import { settings } from "../config.js";
import { notConfigured, unauthorized } from "../errors.js";
import { applyPullRequestEvent, firstDelivery, verifyBasicSecret, verifyGitHubSignature, verifySharedSecret } from "../webhooks/service.js";
import { findAutomationIntegration, recordTicketAutomationDelivery } from "../ticket-automation/service.js";
import { ticketClientFor } from "../projects.js";
import type { TicketProvider } from "../tickets/common.js";

// Pull request payloads can be large (long descriptions, many labels); everything else keeps the small default limit.
const WEBHOOK_BODY_LIMIT = 5 * 1024 * 1024;
const header = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

interface GitHubPullRequestPayload {
  action?: string;
  pull_request?: { html_url?: string; number?: number; merged?: boolean; head?: { ref?: string } };
  repository?: { html_url?: string };
}

interface AzurePullRequestPayload {
  id?: string;
  eventType?: string;
  resource?: {
    pullRequestId?: number;
    status?: string;
    sourceRefName?: string;
    repository?: { remoteUrl?: string; webUrl?: string };
    _links?: { web?: { href?: string } };
  };
}

interface AzureWorkItemEvent {
  id?: string;
  eventType?: string;
  resource?: {
    id?: number | string;
    revision?: { fields?: Record<string, unknown> };
    fields?: Record<string, unknown>;
  };
  resourceContainers?: { collection?: { baseUrl?: string } };
}

interface JiraIssueEvent {
  webhookEvent?: string;
  issue?: {
    key?: string;
    fields?: {
      project?: { key?: string };
    };
  };
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function ticketEventResult(
  provider: TicketProvider,
  deliveryId: string,
  event: string,
  projectKey: string,
  ticketId: string,
  siteUrl?: string | null,
) {
  const integration = await findAutomationIntegration(provider, projectKey, siteUrl);
  if (!integration) {
    return recordTicketAutomationDelivery({
      provider, delivery_id: deliveryId, event, integration: null, ticket: null,
    });
  }
  const config = integration.ticket_automation as { enabled?: boolean } | null;
  if (!config?.enabled) {
    return recordTicketAutomationDelivery({
      provider, delivery_id: deliveryId, event, integration, ticket: null,
    });
  }
  const client = await ticketClientFor(integration);
  const ticket = await client.getTicket(ticketId);
  return recordTicketAutomationDelivery({ provider, delivery_id: deliveryId, event, integration, ticket });
}

/** Inbound webhooks: signed PR outcomes plus authenticated, proposal-only Jira / Azure Boards ticket events. */
export async function webhookRoutes(app: FastifyInstance): Promise<void> {
  app.post("/webhooks/github", { bodyLimit: WEBHOOK_BODY_LIMIT, schema: { tags: ["Webhooks"], summary: "GitHub repository webhook (pull_request events)", description: "Configure on the repository with content type application/json and the secret from webhooks.github_secret." } }, async (request, reply) => {
    if (!settings.WEBHOOKS_GITHUB_SECRET) throw notConfigured("webhooks.github_secret");
    if (!verifyGitHubSignature(settings.WEBHOOKS_GITHUB_SECRET, request.rawBody ?? Buffer.alloc(0), header(request.headers["x-hub-signature-256"]))) {
      throw unauthorized("Bad signature");
    }
    const event = header(request.headers["x-github-event"]) ?? "unknown";
    const delivery = header(request.headers["x-github-delivery"]);
    if (event === "ping" || !delivery) return reply.code(204).send();
    if (!(await firstDelivery("github", delivery, event))) return reply.code(204).send();
    const payload = (request.body ?? {}) as GitHubPullRequestPayload;
    const pull = payload.pull_request;
    if (event === "pull_request" && pull?.head?.ref && payload.repository?.html_url && ["opened", "reopened", "closed"].includes(payload.action ?? "")) {
      await applyPullRequestEvent({
        repository_url: payload.repository.html_url,
        branch: pull.head.ref,
        outcome: payload.action === "closed" ? (pull.merged ? "merged" : "closed") : "opened",
        pr_url: pull.html_url ?? null,
        pr_number: pull.number ?? null,
      });
    }
    return reply.code(204).send();
  });

  app.post("/webhooks/azure-devops", { bodyLimit: WEBHOOK_BODY_LIMIT, schema: { tags: ["Webhooks"], summary: "Azure DevOps service hook (pull request created / updated / merged)", description: "Configure a Web Hooks service hook with basic authentication; the password must be webhooks.azure_devops_secret." } }, async (request, reply) => {
    if (!settings.WEBHOOKS_AZURE_DEVOPS_SECRET) throw notConfigured("webhooks.azure_devops_secret");
    if (!verifyBasicSecret(settings.WEBHOOKS_AZURE_DEVOPS_SECRET, header(request.headers.authorization))) throw unauthorized("Bad credentials");
    const payload = (request.body ?? {}) as AzurePullRequestPayload;
    if (!payload.id || !payload.eventType || !(await firstDelivery("azure_devops", payload.id, payload.eventType))) return reply.code(204).send();
    const resource = payload.resource;
    const branch = resource?.sourceRefName?.replace(/^refs\/heads\//, "");
    const repositoryUrl = resource?.repository?.webUrl ?? resource?.repository?.remoteUrl;
    if (payload.eventType.startsWith("git.pullrequest") && branch && repositoryUrl) {
      const outcome = resource?.status === "completed" ? "merged" : resource?.status === "abandoned" ? "closed" : payload.eventType === "git.pullrequest.created" ? "opened" : null;
      if (outcome) {
        await applyPullRequestEvent({
          repository_url: repositoryUrl,
          branch,
          outcome,
          pr_url: resource?.pullRequestId ? `${repositoryUrl}/pullrequest/${resource.pullRequestId}` : null,
          pr_number: resource?.pullRequestId ?? null,
        });
      }
    }
    return reply.code(204).send();
  });

  app.post("/webhooks/azure-boards", {
    bodyLimit: WEBHOOK_BODY_LIMIT,
    schema: {
      tags: ["Webhooks"],
      summary: "Azure Boards workitem.updated ticket automation proposal",
      description: "Configure an Azure DevOps Work Item Updated service hook with HTTP Basic authentication; its password must be webhooks.azure_devops_secret. Supports the standard envelope {id,eventType:'workitem.updated',resource:{id,revision:{fields:{System.TeamProject}}},resourceContainers:{collection:{baseUrl}}}. It only creates a proposal when exactly one connected project matches (including collection URL when supplied) and the configured label is on the live work item; it never starts a run.",
    },
  }, async (request, reply) => {
    if (!settings.WEBHOOKS_AZURE_DEVOPS_SECRET) throw notConfigured("webhooks.azure_devops_secret");
    if (!verifyBasicSecret(settings.WEBHOOKS_AZURE_DEVOPS_SECRET, header(request.headers.authorization))) throw unauthorized("Bad credentials");
    const payload = (request.body ?? {}) as AzureWorkItemEvent;
    if (!text(payload.id) || !text(payload.eventType)) {
      return reply.code(400).send({ status: "rejected", reason: "invalid_azure_boards_event_envelope" });
    }
    if (payload.eventType !== "workitem.updated") {
      const result = await recordTicketAutomationDelivery({
        provider: "azure_boards", delivery_id: payload.id!, event: payload.eventType!,
        integration: null, ticket: null, ignore_reason: "unsupported_event",
      });
      return reply.code(result.status === "duplicate" ? 200 : 202).send(result);
    }
    const resource = object(payload.resource);
    const revision = object(resource?.revision);
    const fields = object(revision?.fields) ?? object(resource?.fields);
    const projectKey = text(fields?.["System.TeamProject"]);
    const containers = object(payload.resourceContainers);
    const collection = object(containers?.collection);
    const collectionUrl = text(collection?.baseUrl);
    const normalizedSite = collectionUrl?.replace(/\/+$/, "") ?? null;
    const ticketId = resource?.id === undefined ? null : String(resource.id);
    if (!resource || !ticketId || !/^\d+$/.test(ticketId) || !projectKey) {
      return reply.code(400).send({ status: "rejected", reason: "unsupported_azure_boards_workitem_updated_shape" });
    }
    const result = await ticketEventResult("azure_boards", payload.id!, payload.eventType!, projectKey, ticketId, normalizedSite);
    return reply.code(result.status === "duplicate" ? 200 : 202).send(result);
  });

  app.post("/webhooks/jira", {
    bodyLimit: WEBHOOK_BODY_LIMIT,
    schema: {
      tags: ["Webhooks"],
      summary: "Jira Cloud issue created / updated ticket automation proposal",
      description: "Configure Jira Cloud issue_created and issue_updated webhook events, sending X-SDLC-Webhook-Secret equal to webhooks.jira_secret. Supports {webhookEvent:'jira:issue_created'|'jira:issue_updated',issue:{key,fields:{project:{key}}}}. It only creates a proposal when the connected project's configured label is on the live issue; it never starts a run.",
    },
  }, async (request, reply) => {
    if (!settings.WEBHOOKS_JIRA_SECRET) throw notConfigured("webhooks.jira_secret");
    if (!verifySharedSecret(settings.WEBHOOKS_JIRA_SECRET, header(request.headers["x-sdlc-webhook-secret"]))) throw unauthorized("Bad credentials");
    const payload = (request.body ?? {}) as JiraIssueEvent;
    const issue = object(payload.issue);
    const fields = object(issue?.fields);
    const project = object(fields?.project);
    const event = text(payload.webhookEvent);
    const deliveryId = header(request.headers["x-atlassian-webhook-identifier"]);
    if (!event || !deliveryId) {
      return reply.code(400).send({ status: "rejected", reason: "jira_webhook_event_and_identifier_required" });
    }
    if (event !== "jira:issue_created" && event !== "jira:issue_updated") {
      const result = await recordTicketAutomationDelivery({
        provider: "jira", delivery_id: deliveryId, event, integration: null, ticket: null, ignore_reason: "unsupported_event",
      });
      return reply.code(result.status === "duplicate" ? 200 : 202).send(result);
    }
    const projectKey = text(project?.key);
    const ticketId = text(issue?.key);
    if (!projectKey || !ticketId || !/^([A-Za-z][A-Za-z0-9_]*)-\d+$/.test(ticketId)) {
      return reply.code(400).send({ status: "rejected", reason: "unsupported_jira_issue_event_shape" });
    }
    const result = await ticketEventResult("jira", deliveryId, event, projectKey, ticketId);
    return reply.code(result.status === "duplicate" ? 200 : 202).send(result);
  });
}
