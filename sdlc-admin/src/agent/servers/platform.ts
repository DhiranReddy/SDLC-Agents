import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { safeRedirectPath } from "../../auth/google.js";
import { settings } from "../../config.js";
import { connectionProviders } from "../../connections/providers.js";
import { listAccessibleRepositories } from "../../connections/repositories.js";
import { listConnections, startConnection } from "../../connections/service.js";
import { pool } from "../../db.js";
import { forbidden } from "../../errors.js";
import { adminRoles, memberRoles, pullRequestRoles, pushRoles, roleLabels, type AuthenticatedUser, type UserRole } from "../../models.js";
import { notificationEvents } from "../../notifications/message.js";
import { channelKinds } from "../../notifications/senders.js";
import { createChannel, listChannels, testChannel } from "../../notifications/service.js";
import { connectTicketSystem, findProjectByName, getProjectSummary, listProjects, onboardProject } from "../../projects.js";
import { activeStatuses } from "../../runs/events.js";
import { cancelRun, closePullRequest, getPullRequestApproval, getRun, listRuns, pushPreparedRun, retryRun, startFix } from "../../runs/service.js";
import { getTeamReview } from "../../runs/team-review.js";
import { providers } from "../../scm/repository-url.js";
import { ticketProviders, userRequestKinds } from "../../tickets/common.js";
import { fetchTicket, getStoredTicket, ticketBrief } from "../../tickets/service.js";
import { isSafeBranchName } from "../../utils.js";
import { fail, guarded, ok, okJson } from "../toolbox.js";
import { planMarkdown, type PlanData, type PlanInput } from "../../chat/plans.js";

export interface ChatContext {
  user: AuthenticatedUser;
  model?: string;
  /** The chat this agent turn belongs to; null for external MCP clients connecting over /mcp. */
  session_id: string | null;
}

/** Same role rules as the REST API, enforced inside each tool. */
function requireRole(user: AuthenticatedUser, roles: readonly UserRole[]): void {
  if (!roles.includes(user.role)) {
    throw forbidden(`Only ${roles.map((role) => roleLabels[role]).join(" or ")} can do this; you are ${roleLabels[user.role]} in this team`);
  }
}

async function sessionState(sessionId: string | null) {
  if (!sessionId) return { project_id: null, ticket_id: null };
  const result = await pool.query<{ project_id: string | null; ticket_id: string | null }>(
    "SELECT project_id, ticket_id FROM chat_sessions WHERE id = $1",
    [sessionId],
  );
  return result.rows[0] ?? { project_id: null, ticket_id: null };
}

async function latestRunId(context: ChatContext, runId?: string): Promise<string | null> {
  if (runId) return runId;
  const runs = await listRuns(context.user.org_id, context.session_id
    ? { chat_session_id: context.session_id, limit: 1 }
    : { requested_by_id: context.user.id, limit: 1 });
  return runs[0]?.id ?? null;
}

async function hasPendingPlan(sessionId: string | null): Promise<boolean> {
  if (!sessionId) return false;
  const pending = await pool.query("SELECT 1 FROM chat_messages WHERE session_id = $1 AND kind = 'plan' AND data->>'status' = 'pending'", [sessionId]);
  return Boolean(pending.rowCount);
}

const branchName = z.string().trim().min(1).max(255).refine(isSafeBranchName, { message: "invalid git branch name" });
const userRequestSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(8000),
  kind: z.enum(userRequestKinds),
  acceptance_criteria: z.array(z.string().trim().min(1).max(1000)).max(20).optional(),
});

type ScmProvider = (typeof providers)[number];
type TicketProvider = (typeof ticketProviders)[number];
type ChannelKind = (typeof channelKinds)[number];
type NotificationEvent = (typeof notificationEvents)[number];

/**
 * Platform MCP server: everything a signed-in user can do with the platform, as tools. Used by the chat
 * agent in-process and exposed to external MCP clients (VS Code, Claude Desktop...) at POST /mcp.
 */
export function platformServer(context: ChatContext): McpServer {
  const server = new McpServer({ name: "sdlc-platform", version: "1.0.0" });
  const { user } = context;

  // ---- Accounts and onboarding -------------------------------------------------------------

  server.registerTool("list_connections", {
    description: "Shows which accounts the user has connected (github, azure_devops, atlassian) and which are still missing.",
    inputSchema: {},
  }, guarded(async () => {
    const connections = await listConnections(user.id);
    return okJson({
      connected: connections.map(({ provider, account_name, metadata }) => ({ provider, account_name, ...metadata })),
      missing: connectionProviders.filter((provider) => !connections.some((connection) => connection.provider === provider)),
    });
  }));

  server.registerTool("connect_account", {
    description: "Returns a sign-in link to connect GitHub, Azure DevOps (Repos and Boards) or Atlassian (Jira) with OAuth. Give the link to the user to open; it expires in 10 minutes.",
    inputSchema: {
      provider: z.enum(connectionProviders),
      redirect_to: z.string().max(500).optional().describe("Frontend path to return to afterwards, default /chat"),
    },
  }, guarded(async ({ provider, redirect_to }: { provider: (typeof connectionProviders)[number]; redirect_to?: string }) => {
    const { authorize_url } = await startConnection(user, provider, safeRedirectPath(redirect_to ?? "/chat"));
    return ok(`Open this link to connect ${provider}: ${authorize_url}`);
  }));

  server.registerTool("list_repositories", {
    description: "Lists repositories the user's connected GitHub or Azure DevOps account can access, to choose one for onboarding.",
    inputSchema: {
      provider: z.enum(providers),
      search: z.string().max(200).optional().describe("Case-insensitive filter on the repository name"),
    },
  }, guarded(async ({ provider, search }: { provider: ScmProvider; search?: string }) => {
    requireRole(user, adminRoles);
    const { items: repositories } = await listAccessibleRepositories(user, provider);
    const filtered = search ? repositories.filter((repo) => repo.full_name.toLowerCase().includes(search.toLowerCase())) : repositories;
    return okJson({ total: filtered.length, items: filtered.slice(0, 100) });
  }));

  server.registerTool("onboard_project", {
    description: "Onboards a repository as a project using the user's connected GitHub / Azure DevOps account: verifies the repository and branches, detects the language and build/test commands, and saves it. Confirm the details with the user first.",
    inputSchema: {
      project_name: z.string().trim().min(1).max(200),
      provider: z.enum(providers),
      repository_url: z.string().trim().min(1).max(500).describe("https://github.com/<owner>/<repo> or https://dev.azure.com/<org>/<project>/_git/<repo>"),
      branches: z.array(branchName).min(1).max(20),
      default_branch: branchName.optional().describe("Base branch fixes start from and PRs target, e.g. dev; defaults to the first branch"),
      description: z.string().trim().max(2000).optional(),
    },
  }, guarded(async (input: { project_name: string; provider: ScmProvider; repository_url: string; branches: string[]; default_branch?: string; description?: string }) => {
    requireRole(user, adminRoles);
    if (input.default_branch && !input.branches.includes(input.default_branch)) return fail("default_branch must be one of branches");
    const project = await onboardProject(user, input);
    return okJson({
      onboarded: project.name,
      repository: project.repository.url,
      base_branch: project.default_branch,
      toolchain: project.run_config,
      next_step: "You can start a bug fix, feature or enhancement in chat now. Connect a ticket system only if you want to import Jira or Azure Boards work items.",
    });
  }));

  server.registerTool("connect_ticket_system", {
    description: "Connects an onboarded project to Jira (needs the atlassian connection) or Azure Boards (needs the azure_devops connection) and verifies access.",
    inputSchema: {
      project_name: z.string().min(1),
      provider: z.enum(ticketProviders),
      project_key: z.string().trim().min(1).max(200).describe("Jira project key (e.g. BUG) or Azure DevOps project name"),
      jira_site: z.string().trim().max(300).optional().describe("Jira site URL; only needed when the Atlassian account has several sites"),
      azure_organization: z.string().trim().max(200).optional(),
      acceptance_criteria_field: z.string().trim().max(200).optional(),
    },
  }, guarded(async ({ project_name, ...input }: { project_name: string; provider: TicketProvider; project_key: string; jira_site?: string; azure_organization?: string; acceptance_criteria_field?: string }) => {
    requireRole(user, adminRoles);
    const project = await findProjectByName(user.org_id, project_name);
    return okJson(await connectTicketSystem(user, { project_id: project.id, ...input }));
  }));

  server.registerTool("list_projects", {
    description: "Lists the projects onboarded by the user's organisation, with repository, base branch and connected ticket system.",
    inputSchema: {},
  }, guarded(async () => {
    const projects = await listProjects(user.org_id);
    return okJson(projects.map((project) => ({
      name: project.name,
      repository: project.repository.url,
      base_branch: project.default_branch,
      stack: project.run_config.stack,
      ticket_system: project.ticket_system ? `${project.ticket_system.provider} ${project.ticket_system.project_key}` : "not connected",
    })));
  }));

  server.registerTool("get_project", {
    description: "Shows an onboarded project's details: repository, branches, toolchain commands and agent policy.",
    inputSchema: { project_name: z.string().min(1) },
  }, guarded(async ({ project_name }: { project_name: string }) => {
    const project = await findProjectByName(user.org_id, project_name);
    return okJson(await getProjectSummary(user.org_id, project.id));
  }));

  // ---- Tickets and fixes -------------------------------------------------------------------

  server.registerTool("get_ticket", {
    description: "Fetches a ticket live from Jira / Azure Boards, stores it, and makes it the current ticket of this chat. Accepts 7325, #7325, BUG-7325, bug 7325 or natural phrases such as 'please fix bug 7325' for a connected Jira key. Uses the focused project when present. Do not invent an ID from a ticket title.",
    inputSchema: {
      ticket_id: z.string().min(1),
      project_name: z.string().optional().describe("Only needed when several projects have ticket systems and the id is ambiguous"),
    },
  }, guarded(async ({ ticket_id, project_name }: { ticket_id: string; project_name?: string }) => {
    const state = await sessionState(context.session_id);
    const ticket = await fetchTicket(user, ticket_id, project_name ?? state.project_id);
    if (context.session_id) {
      await pool.query("UPDATE chat_sessions SET ticket_id = $2, project_id = $3, title = $4, updated_at = now() WHERE id = $1",
        [context.session_id, ticket.id, ticket.project_id, `${ticket.details.ticket_id}: ${ticket.details.title}`.slice(0, 200)]);
    }
    return ok(`Ticket stored (ticket system of project "${ticket.project_name}").\n\n${ticketBrief(ticket.details)}`);
  }));

  server.registerTool("propose_plan", {
    description: "Shows the user a work plan for approval (summary, steps, files, tests, risks). Use it for /plan requests and for risky or large changes; provide either ticket_id or user_request. After calling it, stop and wait — do not call start_fix until the user approves the plan.",
    inputSchema: {
      ticket_id: z.string().trim().min(1).max(100).optional(),
      user_request: userRequestSchema.optional(),
      project_name: z.string().trim().min(1).max(200),
      summary: z.string().trim().min(1).max(4000).describe("The approach in a few sentences"),
      steps: z.array(z.string().trim().min(1).max(1000)).min(1).max(20),
      files: z.array(z.string().trim().min(1).max(500)).max(50).describe("Repository paths likely to change"),
      tests: z.array(z.string().trim().min(1).max(1000)).max(20).describe("Tests to add or run"),
      risks: z.array(z.string().trim().min(1).max(1000)).max(20),
    },
  }, guarded(async (input: PlanInput) => {
    if (Boolean(input.ticket_id) === Boolean(input.user_request)) {
      return fail("Provide either a ticket_id or user_request for the plan");
    }
    const plan = {
      ...input,
      ...(input.ticket_id ? { ticket_id: input.ticket_id.replace(/^#/, "") } : {}),
    };
    if (!context.session_id) return ok(`Share this plan with the user and wait for approval:\n\n${planMarkdown(plan)}`);
    await pool.query(
      "UPDATE chat_messages SET data = data || '{\"status\": \"superseded\"}'::jsonb WHERE session_id = $1 AND kind = 'plan' AND data->>'status' = 'pending'",
      [context.session_id],
    );
    await pool.query(
      "INSERT INTO chat_messages (session_id, role, content, kind, data) VALUES ($1, 'assistant', $2, 'plan', $3)",
      [context.session_id, planMarkdown(plan), JSON.stringify({ ...plan, status: "pending" } satisfies PlanData)],
    );
    return ok("Plan shown to the user; wait for approval before starting the fix.");
  }));

  server.registerTool("start_fix", {
    description: "Starts isolated code work for a ticket or direct user request on the named project: clone, analyze, implement and test in a sandbox. A ticket is optional. Superadmins and Solution developers automatically push a dedicated ticket-named bugfix/ or feature/ branch when checks and project policy allow, then wait for PR review. Contributors stop as 'prepared' and share the run id for a Developer/Superadmin to review and push without rerunning the AI. Only a Superadmin may ask the agent to create a PR, after explicit confirmation; nothing is merged. Only call after the project is clear and after plan approval if you proposed one.",
    inputSchema: {
      project_name: z.string().min(1).describe("Onboarded project name confirmed by the user"),
      ticket_id: z.string().optional().describe("For work imported from Jira or Azure Boards; defaults to the current ticket in this chat"),
      user_request: userRequestSchema.optional().describe("A direct bug, feature, enhancement or task request; use when no ticket is being worked on"),
      instructions: z.string().optional().describe("Extra guidance from the user, e.g. answers to clarifying questions"),
    },
  }, guarded(async ({ project_name, ticket_id, user_request, instructions }: {
    project_name: string;
    ticket_id?: string;
    user_request?: z.infer<typeof userRequestSchema>;
    instructions?: string;
  }) => {
    requireRole(user, memberRoles);
    if (ticket_id && user_request) return fail("Choose either ticket_id or user_request, not both");
    if (await hasPendingPlan(context.session_id)) return fail("A proposed plan is waiting for the user's decision; ask them to approve it (or request changes) first");
    const project = await findProjectByName(user.org_id, project_name);
    let ticketId: string | undefined = ticket_id?.replace(/^#/, "");
    if (!ticketId && !user_request) {
      const state = await sessionState(context.session_id);
      if (state.ticket_id) ticketId = (await getStoredTicket(user.org_id, state.ticket_id)).details.ticket_id;
    }
    if (!ticketId && !user_request) return fail("No ticket is selected. Pass a ticket_id or the user's direct request in user_request.");
    const started = user_request
      ? await startFix(user, { project_id: project.id, user_request, chat_session_id: context.session_id, instructions, model: context.model })
      : await startFix(user, { project_id: project.id, ticket_id: ticketId!, chat_session_id: context.session_id, instructions, model: context.model });
    if (context.session_id) {
      await pool.query("UPDATE chat_sessions SET project_id = $2, updated_at = now() WHERE id = $1", [context.session_id, project.id]);
    }
    return okJson({ ...started, note: "The fix runs in the background; use get_run_status to follow it." });
  }));

  server.registerTool("retry_fix", {
    description: "Starts a new run for failed, cancelled or awaiting-input work, retaining the original model, requirements and guidance. Only call when the user explicitly requests retry or answers the run's clarification question. Pass their answer or extra guidance as instructions; it is appended to the original instructions. Starts a separate branch, never updates an existing PR; a branch may already exist from the earlier run.",
    inputSchema: {
      run_id: z.string().uuid().optional(),
      approved: z.boolean().describe("True only after the user explicitly asks to retry or supplies the requested clarification"),
      instructions: z.string().trim().min(1).max(8000).optional(),
    },
  }, guarded(async ({ run_id, approved, instructions }: { run_id?: string; approved: boolean; instructions?: string }) => {
    requireRole(user, memberRoles);
    if (await hasPendingPlan(context.session_id)) return fail("A proposed plan is waiting for the user's decision; ask them to approve it (or request changes) first");
    const id = await latestRunId(context, run_id);
    if (!id) return fail("No fix has been started yet");
    const previous = await getRun(user.org_id, id);
    const guidance = instructions === undefined ? undefined
      : [previous.instructions, `Additional guidance:\n${instructions}`].filter(Boolean).join("\n\n");
    const result = await retryRun(user, id, { approved, instructions: guidance }, context.session_id);
    if (context.session_id) {
      await pool.query("UPDATE chat_sessions SET project_id = $2, updated_at = now() WHERE id = $1", [context.session_id, previous.project_id]);
    }
    return okJson({ ...result, note: "A new run is queued with the original model and requirements. Use get_run_status to follow it." });
  }));

  server.registerTool("get_run_status", {
    description: "Shows the status, branch, checks and summary of a fix run (defaults to the latest run in this chat).",
    inputSchema: { run_id: z.string().uuid().optional() },
  }, guarded(async ({ run_id }: { run_id?: string }) => {
    const id = await latestRunId(context, run_id);
    if (!id) return fail("No fix has been started yet");
    const run = await getRun(user.org_id, id);
    return okJson({
      id: run.id, project: run.project_name, ticket: run.ticket, status: run.status, branch: run.branch, base_branch: run.base_branch,
      attempts: run.attempts, summary: run.summary, root_cause: run.root_cause, test_instructions: run.test_instructions,
      error: run.error, pr_url: run.pr_url, checks: run.check_results.map((check) => `${check.name}: ${check.status}`),
    });
  }));

  server.registerTool("list_my_runs", {
    description: "Lists the user's recent fix runs, optionally only open ones (in progress, needing input or ready for test).",
    inputSchema: { open_only: z.boolean().optional() },
  }, guarded(async ({ open_only }: { open_only?: boolean }) => {
    const runs = await listRuns(user.org_id, { requested_by_id: user.id, limit: 20 });
    const filtered = open_only ? runs.filter((run) => [...activeStatuses, "prepared", "ready_for_test", "needs_input"].includes(run.status)) : runs;
    return okJson(filtered.map((run) => ({ id: run.id, ticket: run.ticket.id, title: run.ticket.title, project: run.project_name, status: run.status, branch: run.branch, pr_url: run.pr_url })));
  }));

  server.registerTool("raise_pull_request", {
    description: "Offers a Super admin two choices: review and approve manually on the run page, or have SDLC Agent create the PR after explicit confirmation in the chat approval card. Only prepares the choices; never creates a PR itself.",
    inputSchema: { run_id: z.string().uuid().optional() },
  }, guarded(async ({ run_id }: { run_id?: string }) => {
    requireRole(user, pullRequestRoles);
    const id = await latestRunId(context, run_id);
    if (!id) return fail("No fix has been started yet");
    const approval = await getPullRequestApproval(user.org_id, id);
    return okJson({
      ...approval,
      run_path: `/runs/${approval.run_id}`,
      run_url: context.session_id ? undefined : new URL(`/runs/${approval.run_id}`, settings.APP_FRONTEND_URL).toString(),
      note: "Choose Create PR to open the provider's prefilled PR form in a new tab and submit it yourself, or Create PR for me to review this published revision and explicitly Confirm and raise PR in chat. Only a Super admin can use agent-created PRs. Existing role, project, revision and remote-head checks still apply. No pull request has been created.",
    });
  }));

  server.registerTool("push_prepared_fix", {
    description: "For a prepared fix, offers an in-chat Review and push card bound to the exact saved revision. The user can review the diff and checks, then explicitly confirm approval and the feature-branch push without leaving chat or rerunning the AI. Does not create a PR. Solution developer or Super admin only. Call when the user requests or approves pushing a saved run. External MCP clients must record revision approval before pushing.",
    inputSchema: { run_id: z.string().uuid().describe("Run id the contributor shared") },
  }, guarded(async ({ run_id }: { run_id: string }) => {
    requireRole(user, pushRoles);
    if (context.session_id) {
      const saved = await getRun(user.org_id, run_id);
      if (saved.status !== "prepared" || !saved.has_saved_fix) return fail("Only a prepared fix with saved changes can be pushed");
      const review = await getTeamReview(user, run_id);
      if (review.can_review && review.revision) {
        await pool.query("UPDATE chat_sessions SET project_id = $2, updated_at = now() WHERE id = $1", [context.session_id, saved.project_id]);
        return okJson({
          run_id: saved.id, revision: review.revision, base_branch: saved.base_branch,
          run_path: `/runs/${saved.id}`,
          note: "Show the Review and push card. Review the saved diff and checks, then click Confirm approval and push to record approval of this exact revision and queue the feature-branch push together. Nothing has been pushed or queued yet. A chat yes alone does not submit the card. Do not call raise_pull_request while this run is prepared; PR review and confirmation happen only after the push finishes.",
        });
      }
    }
    const run = await pushPreparedRun(user, run_id);
    if (context.session_id) {
      await pool.query("UPDATE chat_sessions SET project_id = $2, updated_at = now() WHERE id = $1", [context.session_id, run.project_id]);
    }
    return okJson({ run_id: run.id, ticket: run.ticket.id, project: run.project_name, status: run.status, note: "Pushing in the background; use get_run_status to follow it." });
  }));

  server.registerTool("close_pull_request", {
    description: "Closes (abandons) a pull request that SDLC Agent raised for this team, without merging; the branch is kept. Super admin only. Only call when the user explicitly asks to close or delete the PR.",
    inputSchema: { run_id: z.string().uuid().optional() },
  }, guarded(async ({ run_id }: { run_id?: string }) => {
    requireRole(user, pullRequestRoles);
    const id = await latestRunId(context, run_id);
    if (!id) return fail("No fix has been started yet");
    const run = await closePullRequest(user, id);
    return ok(`Pull request ${run.pr_url} closed; run ${run.id} is now ${run.status}.`);
  }));

  server.registerTool("cancel_fix", {
    description: "Cancels a fix run that is still in progress.",
    inputSchema: { run_id: z.string().uuid().optional() },
  }, guarded(async ({ run_id }: { run_id?: string }) => {
    requireRole(user, memberRoles);
    const id = await latestRunId(context, run_id);
    if (!id) return fail("No fix has been started yet");
    const run = await cancelRun(user, id);
    return ok(`Run ${run.id} is now ${run.status}.`);
  }));

  // ---- Notifications -----------------------------------------------------------------------

  server.registerTool("list_notification_channels", {
    description: "Lists the Slack / Teams / Outlook / Gmail channels that receive fix notifications.",
    inputSchema: {},
  }, guarded(async () => okJson(await listChannels(user.org_id))));

  server.registerTool("add_notification_channel", {
    description: "Adds a notification channel. target is a Slack incoming webhook URL, a Teams Workflows webhook URL, or comma-separated email addresses for outlook/gmail. Omit project_name for all projects.",
    inputSchema: {
      kind: z.enum(channelKinds),
      name: z.string().trim().min(1).max(200),
      target: z.string().trim().min(1).max(2000),
      project_name: z.string().optional(),
      events: z.array(z.enum(notificationEvents)).min(1).optional().describe("Defaults to every event"),
    },
  }, guarded(async ({ project_name, events, ...input }: { kind: ChannelKind; name: string; target: string; project_name?: string; events?: NotificationEvent[] }) => {
    requireRole(user, adminRoles);
    const project = project_name ? await findProjectByName(user.org_id, project_name) : null;
    const channel = await createChannel(user, { ...input, project_id: project?.id ?? null, events: events ?? [...notificationEvents] });
    return okJson({ ...channel, note: "Use test_notification_channel to send a sample message." });
  }));

  server.registerTool("test_notification_channel", {
    description: "Sends a sample notification to a channel to check it is set up correctly.",
    inputSchema: { channel_id: z.string().uuid() },
  }, guarded(async ({ channel_id }: { channel_id: string }) => {
    requireRole(user, adminRoles);
    await testChannel(user, channel_id);
    return ok("Test notification sent.");
  }));

  return server;
}
