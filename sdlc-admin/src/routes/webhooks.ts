import type { FastifyInstance } from "fastify";
import { settings } from "../config.js";
import { notConfigured, unauthorized } from "../errors.js";
import { applyPullRequestEvent, firstDelivery, verifyBasicSecret, verifyGitHubSignature } from "../webhooks/service.js";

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

/** Inbound webhooks: pull request outcomes from GitHub and Azure DevOps, signature-verified and deduplicated. */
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
}
