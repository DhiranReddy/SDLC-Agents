import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles, userRoles } from "../models.js";
import { connectTicketSystem, listProjects, onboardProject, updateProjectSettings } from "../projects.js";
import { providers } from "../scm/repository-url.js";
import { ticketProviders } from "../tickets/common.js";
import { fetchTicket } from "../tickets/service.js";
import { isSafeBranchName } from "../utils.js";
import { bearer, errorResponse } from "./auth.js";

const branchName = z.string().trim().min(1).max(255).refine(isSafeBranchName, { message: "invalid git branch name" });
const command = z.string().trim().max(2000).nullable().optional();
const policyBody = z.object({
  max_files_changed: z.number().int().min(1).max(500).optional(),
  max_lines_changed: z.number().int().min(1).max(50_000).optional(),
  protected_paths: z.array(z.string().trim().min(1).max(300)).max(100).optional(),
  max_attempts: z.number().int().min(1).max(5).optional(),
  start_roles: z.array(z.enum(userRoles)).min(1).optional(),
  push_roles: z.array(z.enum(userRoles)).optional(),
  pull_request_roles: z.array(z.enum(userRoles)).optional(),
});

const onboardBody = z.object({
  project_name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  provider: z.enum(providers).describe("github or azure_devops (connect the account first via /connections/{provider}/authorize)"),
  repository_url: z.string().trim().min(1).max(500).describe("https://github.com/<owner>/<repo> or https://dev.azure.com/<org>/<project>/_git/<repo>"),
  branches: z.array(branchName).min(1).max(20).refine((items) => new Set(items).size === items.length, { message: "branches must be unique" }),
  default_branch: branchName.optional().describe("Base branch fixes start from and PRs target, e.g. dev (defaults to the first branch)"),
  run_config: z.object({
    image: z.string().trim().max(300).optional().describe("Sandbox container image, e.g. node:20-bookworm"),
    working_dir: z.string().trim().max(300).optional().describe("Sub-directory for monorepos"),
    install: command,
    build: command,
    lint: command,
    test: command,
  }).optional().describe("Overrides for the auto-detected toolchain (any language)"),
  policy: policyBody.optional().describe("Change-size limits, protected paths, and role permissions"),
}).refine((body) => !body.default_branch || body.branches.includes(body.default_branch), {
  message: "default_branch must be one of branches",
  path: ["default_branch"],
});

const projectOut = z.object({
  id: z.string().uuid(),
  name: z.string(),
  description: z.string().nullable(),
  default_branch: z.string(),
  created_at: z.string(),
  repository: z.object({
    provider: z.enum(providers),
    url: z.string(),
    owner: z.string(),
    azure_project: z.string().nullable(),
    name: z.string(),
    branches: z.array(z.string()),
  }),
  ticket_system: z.object({ provider: z.enum(ticketProviders), site_url: z.string(), project_key: z.string() }).nullable(),
  run_config: z.unknown().describe("Detected toolchain: stack, languages, sandbox image, install/build/lint/test commands"),
  policy: policyBody.extend({
    start_roles: z.array(z.enum(userRoles)),
    push_roles: z.array(z.enum(userRoles)),
    pull_request_roles: z.array(z.enum(userRoles)),
  }).describe("Agent limits and project-level role policy"),
  repo_memory: z.string(),
});

const ticketIntegrationBody = z.object({
  project_id: z.string().uuid(),
  provider: z.enum(ticketProviders).describe("jira (needs the Atlassian connection) or azure_boards (needs the Azure DevOps connection)"),
  project_key: z.string().trim().min(1).max(200).describe("Jira project key (e.g. BUG) or Azure DevOps project name"),
  jira_site: z.string().trim().max(300).optional().describe("Jira site URL or cloud id; optional when your Atlassian account has one site"),
  azure_organization: z.string().trim().max(200).optional().describe("Azure DevOps organization; defaults to the repository's organization"),
  acceptance_criteria_field: z.string().trim().max(200).optional().describe("Jira custom field id (auto-detected by name when omitted) or Azure field reference name"),
});

const ticketOut = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid(),
  project_name: z.string(),
  fetched_at: z.string(),
  details: z.object({
    provider: z.enum(ticketProviders),
    ticket_id: z.string(),
    url: z.string().nullable(),
    title: z.string(),
    type: z.string().nullable(),
    status: z.string().nullable(),
    priority: z.string().nullable(),
    severity: z.string().nullable(),
    assignee: z.string().nullable(),
    reporter: z.string().nullable(),
    labels: z.array(z.string()),
    created_at: z.string().nullable(),
    updated_at: z.string().nullable(),
    description: z.string().nullable(),
    acceptance_criteria: z.string().nullable(),
    steps_to_reproduce: z.string().nullable(),
    comments: z.array(z.object({ author: z.string().nullable(), created_at: z.string().nullable(), body: z.string() })),
    attachments: z.array(z.object({ id: z.string(), name: z.string(), url: z.string(), size: z.number().nullable(), mime_type: z.string().nullable() })),
    related: z.array(z.object({ relation: z.string(), id: z.string().nullable(), url: z.string().nullable() })),
    raw: z.record(z.string(), z.unknown()),
  }),
});

export async function projectRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post("/user-project-onboarding", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: ["Projects"],
      summary: "Onboard a project from GitHub or Azure DevOps (OAuth)",
      description: "Uses the user's connected GitHub / Azure DevOps account (no PAT). Verifies the repository and branches through the REST API, detects the language and build/test toolchain, and saves the project.",
      security: bearer,
      body: onboardBody,
      response: { 201: projectOut, 400: errorResponse, 409: errorResponse, 412: errorResponse },
    },
  }, async (request, reply) => reply.code(201).send(await onboardProject(currentUser(request), request.body)));

  app.get("/list-onboarded-projects", {
    preHandler: authenticate,
    schema: { tags: ["Projects"], summary: "List onboarded projects", security: bearer, response: { 200: z.object({ items: z.array(projectOut) }) } },
  }, async (request) => ({ items: await listProjects(currentUser(request).org_id) }));

  app.patch("/projects/:project_id/settings", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: ["Projects"],
      summary: "Update project policy, base branch and repository memory",
      security: bearer,
      params: z.object({ project_id: z.string().uuid() }),
      body: z.object({
        default_branch: branchName,
        policy: policyBody,
        repo_memory: z.string().max(8000),
      }),
      response: { 200: projectOut, 400: errorResponse, 403: errorResponse, 404: errorResponse },
    },
  }, async (request) => updateProjectSettings(currentUser(request), request.params.project_id, request.body));

  app.post("/project-ticket-integration", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: ["Ticket system"],
      summary: "Connect a project to Jira or Azure Boards (OAuth)",
      description: "Uses the user's connected Atlassian / Azure DevOps account, verifies the project through the REST API and saves the connection. Calling it again replaces it.",
      security: bearer,
      body: ticketIntegrationBody,
      response: {
        200: z.object({
          project_id: z.string().uuid(),
          provider: z.enum(ticketProviders),
          site_url: z.string(),
          project_key: z.string(),
          remote_project_name: z.string(),
          acceptance_criteria_field: z.string().nullable(),
        }),
        400: errorResponse,
        404: errorResponse,
        412: errorResponse,
      },
    },
  }, async (request) => connectTicketSystem(currentUser(request), request.body));

  app.get("/ticket-details", {
    preHandler: authenticate,
    schema: {
      tags: ["Ticket system"],
      summary: "Fetch and store full ticket / work item metadata",
      description: "Reads the ticket live (Jira issue key or number, Azure Boards work item id) and stores a snapshot. project_id is optional when the ticket id identifies the project.",
      security: bearer,
      querystring: z.object({ ticket_id: z.string().trim().min(1).max(50), project_id: z.string().uuid().optional() }),
      response: { 200: ticketOut, 400: errorResponse, 404: errorResponse, 409: errorResponse, 412: errorResponse },
    },
  }, async (request) => fetchTicket(currentUser(request), request.query.ticket_id, request.query.project_id ?? null));
}
