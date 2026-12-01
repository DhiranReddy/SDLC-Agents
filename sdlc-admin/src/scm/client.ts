import { requestJson, type FetchLike } from "../http.js";
import type { RepositoryRef } from "./repository-url.js";

export interface PullRequestInput {
  title: string;
  head: string;
  base: string;
  body: string;
}

export interface ScmClient {
  getRepository(): Promise<{ default_branch: string | null }>;
  /** Head commit of a branch, or null when the branch does not exist. */
  getBranchSha(branch: string): Promise<string | null>;
  /** Every file path in the repository at a commit (used to detect the toolchain). */
  listFiles(commitSha: string): Promise<string[]>;
  createPullRequest(input: PullRequestInput): Promise<{ url: string; number: number }>;
  /** Closes (GitHub) or abandons (Azure DevOps) a pull request without merging it; the branch is kept. */
  closePullRequest(number: number): Promise<void>;
}

/** HTTP header that authenticates git over HTTPS; passed through the environment, never the URL. */
export function gitAuthHeader(ref: RepositoryRef, token: string): string {
  return ref.provider === "github"
    ? `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`
    : `Authorization: Bearer ${token}`;
}

export function cloneUrl(ref: RepositoryRef): string {
  return ref.provider === "github" ? `${ref.url}.git` : ref.url;
}

class GitHubClient implements ScmClient {
  private readonly base: string;
  private readonly headers: Record<string, string>;

  constructor(private readonly ref: RepositoryRef, token: string, private readonly fetchImpl?: FetchLike) {
    this.base = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}`;
    this.headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  }

  private get<T>(path: string, action: string) {
    return requestJson<T>("GitHub", action, `${this.base}${path}`, { headers: this.headers, fetchImpl: this.fetchImpl });
  }

  async getRepository() {
    const repo = await this.get<{ default_branch?: string }>("", `access repository ${this.ref.owner}/${this.ref.name}`);
    return { default_branch: repo.default_branch ?? null };
  }

  async getBranchSha(branch: string) {
    try {
      const result = await this.get<{ commit?: { sha?: string } }>(`/branches/${encodeURIComponent(branch)}`, `read branch ${branch}`);
      return result.commit?.sha ?? null;
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return null;
      throw error;
    }
  }

  async listFiles(commitSha: string) {
    const tree = await this.get<{ tree?: Array<{ path: string; type: string }> }>(
      `/git/trees/${encodeURIComponent(commitSha)}?recursive=1`,
      "list repository files",
    );
    return (tree.tree ?? []).filter((item) => item.type === "blob").map((item) => item.path);
  }

  async createPullRequest(input: PullRequestInput) {
    const pull = await requestJson<{ html_url: string; number: number }>("GitHub", "create the pull request", `${this.base}/pulls`, {
      headers: this.headers,
      json: input,
      fetchImpl: this.fetchImpl,
    });
    return { url: pull.html_url, number: pull.number };
  }

  async closePullRequest(number: number) {
    await requestJson("GitHub", "close the pull request", `${this.base}/pulls/${number}`, {
      method: "PATCH",
      headers: this.headers,
      json: { state: "closed" },
      fetchImpl: this.fetchImpl,
    });
  }
}

class AzureReposClient implements ScmClient {
  private readonly base: string;
  private readonly headers: Record<string, string>;

  constructor(private readonly ref: RepositoryRef, token: string, private readonly fetchImpl?: FetchLike) {
    const encode = encodeURIComponent;
    this.base = `https://dev.azure.com/${encode(ref.owner)}/${encode(ref.azure_project ?? "")}/_apis/git/repositories/${encode(ref.name)}`;
    this.headers = { Authorization: `Bearer ${token}` };
  }

  private get<T>(path: string, params: Record<string, string>, action: string) {
    const url = new URL(`${this.base}${path}`);
    for (const [key, value] of Object.entries({ ...params, "api-version": "7.1" })) url.searchParams.set(key, value);
    return requestJson<T>("Azure DevOps", action, url.toString(), { headers: this.headers, fetchImpl: this.fetchImpl });
  }

  async getRepository() {
    const repo = await this.get<{ defaultBranch?: string }>("", {}, `access repository ${this.ref.name}`);
    return { default_branch: repo.defaultBranch?.replace(/^refs\/heads\//, "") ?? null };
  }

  async getBranchSha(branch: string) {
    const refs = await this.get<{ value?: Array<{ name?: string; objectId?: string }> }>(
      "/refs", { filter: `heads/${branch}` }, `read branch ${branch}`,
    );
    // The filter is a prefix match, so require the exact ref name.
    return refs.value?.find((item) => item.name === `refs/heads/${branch}`)?.objectId ?? null;
  }

  async listFiles(commitSha: string) {
    const items = await this.get<{ value?: Array<{ path: string; isFolder?: boolean }> }>("/items", {
      scopePath: "/",
      recursionLevel: "Full",
      "versionDescriptor.version": commitSha,
      "versionDescriptor.versionType": "commit",
    }, "list repository files");
    return (items.value ?? []).filter((item) => !item.isFolder).map((item) => item.path.replace(/^\//, ""));
  }

  async createPullRequest(input: PullRequestInput) {
    const pull = await requestJson<{ pullRequestId: number }>("Azure DevOps", "create the pull request",
      `${this.base}/pullrequests?api-version=7.1`, {
        headers: this.headers,
        json: {
          sourceRefName: `refs/heads/${input.head}`,
          targetRefName: `refs/heads/${input.base}`,
          title: input.title,
          description: input.body.slice(0, 4000),
        },
        fetchImpl: this.fetchImpl,
      });
    return { url: `${this.ref.url}/pullrequest/${pull.pullRequestId}`, number: pull.pullRequestId };
  }

  async closePullRequest(number: number) {
    await requestJson("Azure DevOps", "abandon the pull request", `${this.base}/pullrequests/${number}?api-version=7.1`, {
      method: "PATCH",
      headers: this.headers,
      json: { status: "abandoned" },
      fetchImpl: this.fetchImpl,
    });
  }
}

export function createScmClient(ref: RepositoryRef, token: string, fetchImpl?: FetchLike): ScmClient {
  return ref.provider === "github" ? new GitHubClient(ref, token, fetchImpl) : new AzureReposClient(ref, token, fetchImpl);
}
