import { audit } from "./audit.js";
import { settings } from "./config.js";
import { getAccessToken, getUserConnection } from "./connections/service.js";
import { getInstallation, repositoryAppToken } from "./connections/github-app.js";
import { pool, type Queryable } from "./db.js";
import { AppError, badRequest, conflict, forbidden, notFound } from "./errors.js";
import type { FetchLike } from "./http.js";
import { adminRoles, hasRole, type AuthenticatedUser, type UserRole } from "./models.js";
import { createScmClient, type ScmClient } from "./scm/client.js";
import { parseRepositoryUrl, type Provider, type RepositoryRef } from "./scm/repository-url.js";
import { AzureBoardsClient } from "./tickets/azure-boards.js";
import type { TicketClient, TicketConnection, TicketProvider } from "./tickets/common.js";
import { JiraClient } from "./tickets/jira.js";
import { applyOverrides, detectToolchain, type RunConfig, type RunConfigOverrides } from "./toolchain.js";

export interface AgentPolicy {
  max_files_changed: number;
  max_lines_changed: number;
  /** Glob patterns (e.g. "migrations/**", "**\/*.lock") the agent must not modify. */
  protected_paths: string[];
  max_attempts: number;
  start_roles: UserRole[];
  push_roles: UserRole[];
  pull_request_roles: UserRole[];
}

export function defaultPolicy(overrides: Partial<AgentPolicy> = {}): AgentPolicy {
  const allowedPushRoles: UserRole[] = ["super_admin", "developer"];
  const allowedPullRequestRoles: UserRole[] = ["super_admin"];
  return {
    max_files_changed: overrides.max_files_changed ?? 20,
    max_lines_changed: overrides.max_lines_changed ?? 1000,
    protected_paths: overrides.protected_paths ?? [".github/workflows/**", "azure-pipelines*.yml", "**/.env", "**/.env.*"],
    max_attempts: overrides.max_attempts ?? settings.RUN_MAX_ATTEMPTS,
    start_roles: overrides.start_roles ?? ["super_admin", "developer", "contributor"],
    push_roles: overrides.push_roles?.filter((role) => allowedPushRoles.includes(role)) ?? allowedPushRoles,
    pull_request_roles: overrides.pull_request_roles?.filter((role) => allowedPullRequestRoles.includes(role)) ?? allowedPullRequestRoles,
  };
}

export interface OnboardInput {
  project_name: string;
  description?: string;
  provider: Provider;
  repository_url: string;
  branches: string[];
  default_branch?: string;
  run_config?: RunConfigOverrides;
  policy?: Partial<AgentPolicy>;
}

export interface ProjectRow {
  id: string;
  org_id: string;
  name: string;
  description: string | null;
  default_branch: string;
  run_config: RunConfig;
  policy: AgentPolicy;
  repo_memory: string;
  created_at: Date;
}

export interface RepositoryRow {
  id: string;
  provider: Provider;
  url: string;
  owner: string;
  azure_project: string | null;
  name: string;
  branches: string[];
  connection_id: string | null;
  org_id: string;
  scm_auth_mode: "oauth" | "github_app";
}

export interface IntegrationRow {
  id: string;
  provider: TicketProvider;
  connection_id: string | null;
  site_url: string;
  cloud_id: string | null;
  project_key: string;
  acceptance_criteria_field: string | null;
}

export function repositoryRef(row: RepositoryRow): RepositoryRef {
  return { provider: row.provider, url: row.url, host: row.provider === "github" ? "github.com" : "dev.azure.com", owner: row.owner, azure_project: row.azure_project, name: row.name };
}

/** Verifies the repository and branches with the user's OAuth connection, detects the toolchain and saves the project. */
export async function onboardProject(user: AuthenticatedUser, input: OnboardInput, fetchImpl?: FetchLike) {
  const ref = parseRepositoryUrl(input.provider, input.repository_url);
  const name = input.project_name.trim();
  const defaultBranch = input.default_branch ?? input.branches[0];
  if (!input.branches.includes(defaultBranch)) throw badRequest("default_branch must be one of branches");

  const existing = await pool.query(
    "SELECT name FROM projects WHERE org_id = $1 AND lower(name) = lower($2) UNION ALL SELECT url FROM repositories WHERE org_id = $1 AND url = $3",
    [user.org_id, name, ref.url],
  );
  if (existing.rowCount) throw conflict(`A project named "${name}" or the repository ${ref.url} is already onboarded`);

  const useApp = ref.provider === "github" && Boolean(await getInstallation(user.org_id));
  const connection = useApp ? null : await getUserConnection(user.id, input.provider);
  const token = useApp ? await repositoryAppToken(user.org_id, ref, fetchImpl) : (await getAccessToken(connection!.id, fetchImpl)).token;
  const scm = createScmClient(ref, token, fetchImpl);
  await scm.getRepository();
  const shas = await Promise.all(input.branches.map(async (branch) => ({ branch, sha: await scm.getBranchSha(branch) })));
  const missing = shas.filter(({ sha }) => !sha).map(({ branch }) => branch);
  if (missing.length) throw badRequest(`Branches not found in ${ref.url}: ${missing.join(", ")}`);

  const files = await scm.listFiles(shas.find(({ branch }) => branch === defaultBranch)?.sha ?? "");
  const runConfig = applyOverrides(detectToolchain(files), input.run_config);
  const policy = defaultPolicy(input.policy);

  const project = await pool.query<{ id: string; created_at: Date }>(
    `WITH project AS (
       INSERT INTO projects (org_id, name, description, default_branch, run_config, policy, created_by_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at
     ), repo AS (
       INSERT INTO repositories (org_id, project_id, provider, url, owner, azure_project, name, branches, connection_id, scm_auth_mode)
       SELECT $1, id, $8, $9, $10, $11, $12, $13, $14, $15 FROM project
     )
     SELECT id, created_at FROM project`,
    [user.org_id, name, input.description?.trim() || null, defaultBranch, JSON.stringify(runConfig), JSON.stringify(policy), user.id,
      ref.provider, ref.url, ref.owner, ref.azure_project, ref.name, input.branches, connection?.id ?? null, useApp ? "github_app" : "oauth"],
  ).catch((error: unknown) => {
    if ((error as { code?: string }).code === "23505") throw conflict(`"${name}" or ${ref.url} is already onboarded`);
    throw error;
  });
  await audit(user.org_id, user.email, "project.onboard", { project_id: project.rows[0].id, repository: ref.url, branches: input.branches });
  return getProjectSummary(user.org_id, project.rows[0].id);
}

const projectSummarySql = `
  SELECT p.id, p.name, p.description, p.default_branch, p.run_config, p.policy, p.repo_memory, p.created_at,
         r.provider, r.url, r.owner, r.azure_project, r.name AS repository_name, r.branches,
         t.provider AS ticket_provider, t.site_url AS ticket_site_url, t.project_key AS ticket_project_key
  FROM projects p
  JOIN repositories r ON r.project_id = p.id
  LEFT JOIN ticket_integrations t ON t.project_id = p.id
  WHERE p.org_id = $1`;

interface SummaryRow {
  id: string;
  name: string;
  description: string | null;
  default_branch: string;
  run_config: RunConfig;
  policy: AgentPolicy;
  repo_memory: string;
  created_at: Date;
  provider: Provider;
  url: string;
  owner: string;
  azure_project: string | null;
  repository_name: string;
  branches: string[];
  ticket_provider: TicketProvider | null;
  ticket_site_url: string | null;
  ticket_project_key: string | null;
}

function summary(row: SummaryRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    default_branch: row.default_branch,
    created_at: row.created_at.toISOString(),
    repository: {
      provider: row.provider,
      url: row.url,
      owner: row.owner,
      azure_project: row.azure_project,
      name: row.repository_name,
      branches: row.branches,
    },
    ticket_system: row.ticket_provider
      ? { provider: row.ticket_provider, site_url: row.ticket_site_url ?? "", project_key: row.ticket_project_key ?? "" }
      : null,
    run_config: row.run_config,
    policy: defaultPolicy(row.policy),
    repo_memory: row.repo_memory ?? "",
  };
}

export type ProjectSummary = ReturnType<typeof summary>;

export async function listProjects(orgId: string): Promise<ProjectSummary[]> {
  const result = await pool.query<SummaryRow>(`${projectSummarySql} ORDER BY p.created_at DESC`, [orgId]);
  return result.rows.map(summary);
}

export async function getProjectSummary(orgId: string, projectId: string): Promise<ProjectSummary> {
  const result = await pool.query<SummaryRow>(`${projectSummarySql} AND p.id = $2`, [orgId, projectId]);
  if (!result.rows[0]) throw notFound("Project not found");
  return summary(result.rows[0]);
}

export async function assertProjectRole(user: Pick<AuthenticatedUser, "org_id" | "role">, projectId: string, action: "start" | "push" | "pull_request", db: Queryable = pool): Promise<void> {
  const result = await db.query<{ policy: Partial<AgentPolicy> }>(
    "SELECT policy FROM projects WHERE id = $1 AND org_id = $2",
    [projectId, user.org_id],
  );
  if (!result.rows[0]) throw notFound("Project not found");
  const policy = defaultPolicy(result.rows[0].policy);
  const roles = action === "start" ? policy.start_roles : action === "push" ? policy.push_roles : policy.pull_request_roles;
  if (!hasRole(user.role, roles)) throw forbidden(`Your ${user.role} role is not allowed to ${action.replace("_", " ")} runs for this project`);
}

export async function updateProjectSettings(
  user: AuthenticatedUser,
  projectId: string,
  input: { default_branch: string; policy: Partial<AgentPolicy>; repo_memory: string },
): Promise<ProjectSummary> {
  if (!hasRole(user.role, adminRoles)) throw forbidden("Only a Super admin can change project settings");
  const policy = defaultPolicy(input.policy);
  const result = await pool.query(
    `UPDATE projects p
     SET default_branch = $3, policy = $4, repo_memory = $5
     FROM repositories r
     WHERE p.id = $1 AND p.org_id = $2 AND r.project_id = p.id AND $3 = ANY(r.branches)`,
    [projectId, user.org_id, input.default_branch, JSON.stringify(policy), input.repo_memory.trim()],
  );
  if (!result.rowCount) {
    const exists = await pool.query("SELECT 1 FROM projects WHERE id = $1 AND org_id = $2", [projectId, user.org_id]);
    if (!exists.rowCount) throw notFound("Project not found");
    throw badRequest("Choose a base branch from the repository's available branches");
  }
  await audit(user.org_id, user.email, "project.settings.update", {
    project_id: projectId,
    default_branch: input.default_branch,
    policy,
    repo_memory_length: input.repo_memory.trim().length,
  });
  return getProjectSummary(user.org_id, projectId);
}

/** Resolves a project by exact (case-insensitive) name, falling back to a unique partial match. */
export async function findProjectByName(orgId: string, name: string): Promise<ProjectSummary> {
  const projects = await listProjects(orgId);
  const wanted = name.trim().toLowerCase();
  const exact = projects.filter((project) => project.name.toLowerCase() === wanted);
  const matches = exact.length ? exact : projects.filter((project) => project.name.toLowerCase().includes(wanted));
  if (matches.length === 1) return matches[0];
  const names = projects.map((project) => project.name).join(", ") || "none";
  throw notFound(matches.length ? `"${name}" matches several projects: ${matches.map((p) => p.name).join(", ")}` : `No project named "${name}". Onboarded projects: ${names}`);
}

export interface ConnectTicketInput {
  project_id: string;
  provider: TicketProvider;
  project_key: string;
  /** Jira: site URL (https://<site>.atlassian.net) or cloud id; optional when the account has one site. */
  jira_site?: string;
  /** Azure Boards: organization name; optional when the account belongs to one organization. */
  azure_organization?: string;
  acceptance_criteria_field?: string;
}

export async function connectTicketSystem(user: AuthenticatedUser, input: ConnectTicketInput, fetchImpl?: FetchLike) {
  const project = await getProjectSummary(user.org_id, input.project_id);
  const connection = await getUserConnection(user.id, input.provider === "jira" ? "atlassian" : "azure_devops");
  const { token } = await getAccessToken(connection.id, fetchImpl);
  let siteUrl: string;
  let cloudId: string | null = null;
  let apiBase: string;

  if (input.provider === "jira") {
    const sites = (connection.metadata.sites as Array<{ cloud_id: string; url: string; name: string }> | undefined) ?? [];
    const wanted = input.jira_site?.trim().replace(/\/+$/, "").toLowerCase();
    const site = wanted
      ? sites.find((candidate) => candidate.cloud_id === input.jira_site?.trim() || candidate.url.toLowerCase() === wanted)
      : sites.length === 1 ? sites[0] : undefined;
    if (!site) {
      throw badRequest(sites.length
        ? `Choose jira_site from: ${sites.map((candidate) => candidate.url).join(", ")}`
        : "Your Atlassian account has no Jira sites this app can access; reconnect Atlassian and grant access to the site");
    }
    siteUrl = site.url.replace(/\/+$/, "");
    cloudId = site.cloud_id;
    apiBase = `https://api.atlassian.com/ex/jira/${encodeURIComponent(site.cloud_id)}`;
  } else {
    const organizations = (connection.metadata.organizations as string[] | undefined) ?? [];
    const fromRepo = project.repository.provider === "azure_devops" ? project.repository.owner : undefined;
    const organization = input.azure_organization?.trim() || fromRepo || (organizations.length === 1 ? organizations[0] : undefined);
    if (!organization) throw badRequest(`Choose azure_organization from: ${organizations.join(", ") || "(none found)"}`);
    siteUrl = `https://dev.azure.com/${encodeURIComponent(organization)}`;
    apiBase = siteUrl;
  }

  const ticketConnection: TicketConnection = {
    provider: input.provider,
    api_base: apiBase,
    site_url: siteUrl,
    project_key: input.project_key.trim(),
    token,
    acceptance_criteria_field: input.acceptance_criteria_field?.trim() || null,
  };
  const remote = await createTicketClient(ticketConnection, fetchImpl).verify();
  await pool.query(
    `INSERT INTO ticket_integrations (org_id, project_id, provider, connection_id, site_url, cloud_id, project_key, acceptance_criteria_field)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (project_id) DO UPDATE SET provider = EXCLUDED.provider, connection_id = EXCLUDED.connection_id,
       site_url = EXCLUDED.site_url, cloud_id = EXCLUDED.cloud_id, project_key = EXCLUDED.project_key,
       acceptance_criteria_field = EXCLUDED.acceptance_criteria_field, created_at = now()`,
    [user.org_id, project.id, input.provider, connection.id, siteUrl, cloudId, ticketConnection.project_key, ticketConnection.acceptance_criteria_field],
  );
  await audit(user.org_id, user.email, "ticket.connect", { project_id: project.id, provider: input.provider, site: siteUrl, project_key: ticketConnection.project_key });
  return {
    project_id: project.id,
    provider: input.provider,
    site_url: siteUrl,
    project_key: ticketConnection.project_key,
    remote_project_name: remote.project_name,
    acceptance_criteria_field: ticketConnection.acceptance_criteria_field,
  };
}

export function createTicketClient(connection: TicketConnection, fetchImpl?: FetchLike): TicketClient {
  return connection.provider === "jira" ? new JiraClient(connection, fetchImpl) : new AzureBoardsClient(connection, fetchImpl);
}

export async function ticketClientFor(integration: IntegrationRow, fetchImpl?: FetchLike): Promise<TicketClient> {
  const { token } = await getAccessToken(integration.connection_id, fetchImpl);
  return createTicketClient({
    provider: integration.provider,
    api_base: integration.provider === "jira"
      ? `https://api.atlassian.com/ex/jira/${encodeURIComponent(integration.cloud_id ?? "")}`
      : integration.site_url,
    site_url: integration.site_url,
    project_key: integration.project_key,
    token,
    acceptance_criteria_field: integration.acceptance_criteria_field,
  }, fetchImpl);
}

export async function scmClientFor(repository: RepositoryRow, fetchImpl?: FetchLike): Promise<{ client: ScmClient; ref: RepositoryRef; token: string }> {
  const ref = repositoryRef(repository);
  const token = repository.scm_auth_mode === "github_app"
    ? await repositoryAppToken(repository.org_id, ref, fetchImpl)
    : (await getAccessToken(repository.connection_id, fetchImpl)).token;
  return { client: createScmClient(ref, token, fetchImpl), ref, token };
}

export async function loadProject(projectId: string, db: Queryable = pool): Promise<{
  project: ProjectRow;
  repository: RepositoryRow;
  integration: IntegrationRow | null;
}> {
  const project = await db.query<ProjectRow>(
    "SELECT id, org_id, name, description, default_branch, run_config, policy, repo_memory, created_at FROM projects WHERE id = $1",
    [projectId],
  );
  if (!project.rows[0]) throw notFound("Project not found");
  const repository = await db.query<RepositoryRow>(
    "SELECT id, org_id, provider, url, owner, azure_project, name, branches, connection_id, scm_auth_mode FROM repositories WHERE project_id = $1",
    [projectId],
  );
  if (!repository.rows[0]) throw new AppError(500, "Project has no repository");
  const integration = await db.query<IntegrationRow>(
    "SELECT id, provider, connection_id, site_url, cloud_id, project_key, acceptance_criteria_field FROM ticket_integrations WHERE project_id = $1",
    [projectId],
  );
  return {
    project: { ...project.rows[0], policy: defaultPolicy(project.rows[0].policy) },
    repository: repository.rows[0],
    integration: integration.rows[0] ?? null,
  };
}
