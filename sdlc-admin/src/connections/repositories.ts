import { badRequest } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import type { AuthenticatedUser } from "../models.js";
import { parseRepositoryUrl } from "../scm/repository-url.js";
import { githubManageAccessUrl } from "./providers.js";
import { getAccessToken, getUserConnection } from "./service.js";
import { getInstallation, installationRepositories, repositoryAppToken } from "./github-app.js";

export interface RepositoryOption {
  full_name: string;
  url: string;
  default_branch: string | null;
  private: boolean;
  organization: string | null;
  description: string | null;
  language: string | null;
  updated_at: string | null;
  /** Whether the connected account can push; fixes are pushed to a new branch. */
  can_push: boolean | null;
  archived: boolean;
}

export interface RepositoryListing {
  items: RepositoryOption[];
  /** True when the account has more repositories than were returned. */
  truncated: boolean;
  /** GitHub page where the user can grant this app access to organization repositories. */
  manage_access_url: string | null;
}

interface GitHubRepo {
  full_name: string;
  html_url: string;
  default_branch?: string;
  private: boolean;
  owner?: { login?: string };
  description?: string | null;
  language?: string | null;
  pushed_at?: string | null;
  updated_at?: string | null;
  archived?: boolean;
  permissions?: { push?: boolean };
}

const GITHUB_PAGES = 10;

async function tokenFor(user: AuthenticatedUser, provider: "github" | "azure_devops", fetchImpl?: FetchLike) {
  const connection = await getUserConnection(user.id, provider);
  const { token } = await getAccessToken(connection.id, fetchImpl);
  return { connection, headers: { Authorization: `Bearer ${token}` } };
}

/** Repositories (public and private) the user's connected account can access, for the onboarding picker. */
export async function listAccessibleRepositories(user: AuthenticatedUser, provider: "github" | "azure_devops", fetchImpl?: FetchLike): Promise<RepositoryListing> {
  if (provider === "github" && await getInstallation(user.org_id)) {
    const result = await installationRepositories(user.org_id, fetchImpl);
    return {
      items: result.items.map((repo) => ({
        full_name: repo.full_name, url: repo.html_url, default_branch: repo.default_branch ?? null,
        private: repo.private, organization: repo.owner?.login ?? null, description: repo.description ?? null,
        language: repo.language ?? null, updated_at: repo.pushed_at ?? repo.updated_at ?? null,
        can_push: repo.permissions?.push ?? null, archived: repo.archived ?? false,
      })),
      truncated: result.truncated,
      manage_access_url: result.installation.account_type === "Organization"
        ? `https://github.com/organizations/${encodeURIComponent(result.installation.account_login)}/settings/installations/${encodeURIComponent(result.installation.installation_id)}`
        : `https://github.com/settings/installations/${encodeURIComponent(result.installation.installation_id)}`,
    };
  }
  const { connection, headers } = await tokenFor(user, provider, fetchImpl);

  if (provider === "github") {
    const repositories: RepositoryOption[] = [];
    let truncated = false;
    for (let page = 1; page <= GITHUB_PAGES; page++) {
      const batch = await requestJson<GitHubRepo[]>(
        "GitHub", "list repositories",
        `https://api.github.com/user/repos?per_page=100&sort=pushed&visibility=all&affiliation=owner,collaborator,organization_member&page=${page}`,
        { headers: { ...headers, Accept: "application/vnd.github+json" }, fetchImpl },
      );
      repositories.push(...batch.map((repo) => ({
        full_name: repo.full_name,
        url: repo.html_url,
        default_branch: repo.default_branch ?? null,
        private: repo.private,
        organization: repo.owner?.login ?? null,
        description: repo.description ?? null,
        language: repo.language ?? null,
        updated_at: repo.pushed_at ?? repo.updated_at ?? null,
        can_push: repo.permissions?.push ?? null,
        archived: repo.archived ?? false,
      })));
      if (batch.length < 100) break;
      if (page === GITHUB_PAGES) truncated = true;
    }
    return { items: repositories, truncated, manage_access_url: githubManageAccessUrl() };
  }

  const organizations = (connection.metadata.organizations as string[] | undefined) ?? [];
  if (!organizations.length) throw badRequest("Your Azure DevOps account has no organizations; reconnect Azure DevOps");
  const repositories: RepositoryOption[] = [];
  for (const organization of organizations.slice(0, 20)) {
    const result = await requestJson<{ value?: Array<{ name: string; webUrl: string; defaultBranch?: string; isDisabled?: boolean; project?: { name?: string; visibility?: string; lastUpdateTime?: string } }> }>(
      "Azure DevOps", `list repositories in ${organization}`,
      `https://dev.azure.com/${encodeURIComponent(organization)}/_apis/git/repositories?api-version=7.1`,
      { headers, fetchImpl },
    ).catch(() => ({ value: [] }));
    repositories.push(...(result.value ?? []).map((repo) => ({
      full_name: `${organization}/${repo.project?.name ?? ""}/${repo.name}`,
      url: repo.webUrl,
      default_branch: repo.defaultBranch?.replace(/^refs\/heads\//, "") ?? null,
      private: repo.project?.visibility !== "public",
      organization,
      description: null,
      language: null,
      updated_at: repo.project?.lastUpdateTime ?? null,
      can_push: null,
      archived: repo.isDisabled ?? false,
    })));
  }
  return { items: repositories, truncated: false, manage_access_url: null };
}

/** Branch names of a repository the connected account can access (first 300, default branch first). */
export async function listRepositoryBranches(
  user: AuthenticatedUser,
  provider: "github" | "azure_devops",
  repositoryUrl: string,
  fetchImpl?: FetchLike,
): Promise<{ items: string[]; default_branch: string | null }> {
  const ref = parseRepositoryUrl(provider, repositoryUrl);
  const headers = provider === "github" && await getInstallation(user.org_id)
    ? { Authorization: `Bearer ${await repositoryAppToken(user.org_id, ref, fetchImpl)}` }
    : (await tokenFor(user, provider, fetchImpl)).headers;
  let names: string[] = [];
  let defaultBranch: string | null = null;

  if (provider === "github") {
    const base = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}`;
    const githubHeaders = { ...headers, Accept: "application/vnd.github+json" };
    const repo = await requestJson<{ default_branch?: string }>("GitHub", `access ${ref.owner}/${ref.name}`, base, { headers: githubHeaders, fetchImpl });
    defaultBranch = repo.default_branch ?? null;
    for (let page = 1; page <= 3; page++) {
      const batch = await requestJson<Array<{ name: string }>>("GitHub", "list branches", `${base}/branches?per_page=100&page=${page}`, { headers: githubHeaders, fetchImpl });
      names.push(...batch.map((branch) => branch.name));
      if (batch.length < 100) break;
    }
  } else {
    const encode = encodeURIComponent;
    const base = `https://dev.azure.com/${encode(ref.owner)}/${encode(ref.azure_project ?? "")}/_apis/git/repositories/${encode(ref.name)}`;
    const repo = await requestJson<{ defaultBranch?: string }>("Azure DevOps", `access ${ref.name}`, `${base}?api-version=7.1`, { headers, fetchImpl });
    defaultBranch = repo.defaultBranch?.replace(/^refs\/heads\//, "") ?? null;
    const refs = await requestJson<{ value?: Array<{ name: string }> }>("Azure DevOps", "list branches", `${base}/refs?filter=heads/&$top=300&api-version=7.1`, { headers, fetchImpl });
    names = (refs.value ?? []).map((item) => item.name.replace(/^refs\/heads\//, ""));
  }

  names = [...new Set(names)].sort((a, b) => a.localeCompare(b));
  if (defaultBranch) names = [defaultBranch, ...names.filter((name) => name !== defaultBranch)];
  return { items: names.slice(0, 300), default_branch: defaultBranch };
}
