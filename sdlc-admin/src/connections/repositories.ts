import { badRequest } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import type { AuthenticatedUser } from "../models.js";
import { getAccessToken, getUserConnection } from "./service.js";

export interface RepositoryOption {
  full_name: string;
  url: string;
  default_branch: string | null;
  private: boolean;
  organization: string | null;
}

/** Repositories the user's connected account can access, for the onboarding dropdown. */
export async function listAccessibleRepositories(user: AuthenticatedUser, provider: "github" | "azure_devops", fetchImpl?: FetchLike): Promise<RepositoryOption[]> {
  const connection = await getUserConnection(user.id, provider);
  const { token } = await getAccessToken(connection.id, fetchImpl);
  const headers = { Authorization: `Bearer ${token}` };

  if (provider === "github") {
    const repositories: RepositoryOption[] = [];
    for (let page = 1; page <= 5; page++) {
      const batch = await requestJson<Array<{ full_name: string; html_url: string; default_branch?: string; private: boolean; owner?: { login?: string } }>>(
        "GitHub", "list repositories",
        `https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member&page=${page}`,
        { headers: { ...headers, Accept: "application/vnd.github+json" }, fetchImpl },
      );
      repositories.push(...batch.map((repo) => ({
        full_name: repo.full_name,
        url: repo.html_url,
        default_branch: repo.default_branch ?? null,
        private: repo.private,
        organization: repo.owner?.login ?? null,
      })));
      if (batch.length < 100) break;
    }
    return repositories;
  }

  const organizations = (connection.metadata.organizations as string[] | undefined) ?? [];
  if (!organizations.length) throw badRequest("Your Azure DevOps account has no organizations; reconnect Azure DevOps");
  const repositories: RepositoryOption[] = [];
  for (const organization of organizations.slice(0, 20)) {
    const result = await requestJson<{ value?: Array<{ name: string; webUrl: string; defaultBranch?: string; project?: { name?: string } }> }>(
      "Azure DevOps", `list repositories in ${organization}`,
      `https://dev.azure.com/${encodeURIComponent(organization)}/_apis/git/repositories?api-version=7.1`,
      { headers, fetchImpl },
    ).catch(() => ({ value: [] }));
    repositories.push(...(result.value ?? []).map((repo) => ({
      full_name: `${organization}/${repo.project?.name ?? ""}/${repo.name}`,
      url: repo.webUrl,
      default_branch: repo.defaultBranch?.replace(/^refs\/heads\//, "") ?? null,
      private: true,
      organization,
    })));
  }
  return repositories;
}
