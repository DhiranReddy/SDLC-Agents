import { requestJson, type FetchLike } from "../http.js";
import type { RepositoryRef } from "./repository-url.js";

export interface PullRequestInput {
  title: string;
  head: string;
  base: string;
  body: string;
}

export interface PullRequestFeedback {
  kind: "review" | "comment";
  author: string | null;
  body: string;
  path: string | null;
  line: number | null;
  created_at: string | null;
  url: string | null;
}

export interface PullRequestState {
  open: boolean;
  branch: string;
  base: string;
  head_sha: string;
  same_repository: boolean;
  url: string;
}

export interface ScmClient {
  getRepository(): Promise<{ default_branch: string | null }>;
  /** Head commit of a branch, or null when the branch does not exist. */
  getBranchSha(branch: string): Promise<string | null>;
  /** Every file path in the repository at a commit (used to detect the toolchain). */
  listFiles(commitSha: string): Promise<string[]>;
  /** Reads review summaries and inline discussion for a pull request. */
  getPullRequestFeedback(number: number): Promise<PullRequestFeedback[]>;
  getPullRequest(number: number): Promise<PullRequestState>;
  createPullRequest(input: PullRequestInput): Promise<{ url: string; number: number }>;
  /** Closes (GitHub) or abandons (Azure DevOps) a pull request without merging it; the branch is kept. */
  closePullRequest(number: number): Promise<void>;
}

/** HTTP header that authenticates git over HTTPS; passed through the environment, never the URL. */
export function gitAuthHeader(ref: RepositoryRef, token: string): string {
  return ref.provider === "github" ? `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` : `Authorization: Bearer ${token}`;
}

export function cloneUrl(ref: RepositoryRef): string {
  return ref.provider === "github" ? `${ref.url}.git` : ref.url;
}

class GitHubClient implements ScmClient {
  private readonly base: string;
  private readonly headers: Record<string, string>;

  constructor(
    private readonly ref: RepositoryRef,
    token: string,
    private readonly fetchImpl?: FetchLike,
  ) {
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

  async getPullRequestFeedback(number: number) {
    const [reviews, comments] = await Promise.all([
      this.get<Array<{ user?: { login?: string }; body?: string; submitted_at?: string; html_url?: string }>>(
        `/pulls/${number}/reviews?per_page=100`,
        `read reviews for pull request ${number}`,
      ),
      this.get<Array<{ user?: { login?: string }; body?: string; path?: string; line?: number | null; created_at?: string; html_url?: string }>>(
        `/pulls/${number}/comments?per_page=100`,
        `read review comments for pull request ${number}`,
      ),
    ]);
    return [
      ...reviews
        .filter((review) => review.body?.trim())
        .map((review) => ({
          kind: "review" as const,
          author: review.user?.login ?? null,
          body: review.body ?? "",
          path: null,
          line: null,
          created_at: review.submitted_at ?? null,
          url: review.html_url ?? null,
        })),
      ...comments
        .filter((comment) => comment.body?.trim())
        .map((comment) => ({
          kind: "comment" as const,
          author: comment.user?.login ?? null,
          body: comment.body ?? "",
          path: comment.path ?? null,
          line: comment.line ?? null,
          created_at: comment.created_at ?? null,
          url: comment.html_url ?? null,
        })),
    ];
  }

  async getPullRequest(number: number): Promise<PullRequestState> {
    const pull = await this.get<{
      state: string; merged: boolean; html_url: string;
      head: { ref: string; sha: string; repo: { id: number } | null };
      base: { ref: string; repo: { id: number } };
    }>(`/pulls/${number}`, `read pull request ${number}`);
    return {
      open: pull.state === "open" && !pull.merged,
      branch: pull.head.ref, base: pull.base.ref, head_sha: pull.head.sha,
      same_repository: pull.head.repo !== null && pull.head.repo.id === pull.base.repo.id,
      url: pull.html_url,
    };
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

  constructor(
    private readonly ref: RepositoryRef,
    token: string,
    private readonly fetchImpl?: FetchLike,
  ) {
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
    const refs = await this.get<{ value?: Array<{ name?: string; objectId?: string }> }>("/refs", { filter: `heads/${branch}` }, `read branch ${branch}`);
    // The filter is a prefix match, so require the exact ref name.
    return refs.value?.find((item) => item.name === `refs/heads/${branch}`)?.objectId ?? null;
  }

  async listFiles(commitSha: string) {
    const items = await this.get<{ value?: Array<{ path: string; isFolder?: boolean }> }>(
      "/items",
      {
        scopePath: "/",
        recursionLevel: "Full",
        "versionDescriptor.version": commitSha,
        "versionDescriptor.versionType": "commit",
      },
      "list repository files",
    );
    return (items.value ?? []).filter((item) => !item.isFolder).map((item) => item.path.replace(/^\//, ""));
  }

  async getPullRequestFeedback(number: number) {
    const result = await this.get<{
      value?: Array<{
        comments?: Array<{
          content?: string;
          author?: { displayName?: string };
          publishedDate?: string;
          lastUpdatedDate?: string;
          commentType?: string;
          _links?: { html?: { href?: string } };
        }>;
        threadContext?: { filePath?: string; rightFileStart?: { line?: number } };
        _links?: { html?: { href?: string } };
      }>;
    }>(`/pullrequests/${number}/threads`, { $top: "100" }, `read review threads for pull request ${number}`);
    return (result.value ?? []).flatMap((thread) =>
      (thread.comments ?? [])
        .filter((comment) => comment.content?.trim() && comment.commentType !== "system")
        .map((comment) => ({
          kind: "comment" as const,
          author: comment.author?.displayName ?? null,
          body: comment.content ?? "",
          path: thread.threadContext?.filePath ?? null,
          line: thread.threadContext?.rightFileStart?.line ?? null,
          created_at: comment.publishedDate ?? comment.lastUpdatedDate ?? null,
          url: comment._links?.html?.href ?? thread._links?.html?.href ?? null,
        })),
    );
  }

  async getPullRequest(number: number): Promise<PullRequestState> {
    const pull = await this.get<{
      status: string; sourceRefName: string; targetRefName: string;
      lastMergeSourceCommit: { commitId: string }; forkSource?: unknown;
    }>(`/pullrequests/${number}`, {}, `read pull request ${number}`);
    return {
      open: pull.status === "active",
      branch: pull.sourceRefName.replace(/^refs\/heads\//, ""),
      base: pull.targetRefName.replace(/^refs\/heads\//, ""),
      head_sha: pull.lastMergeSourceCommit.commitId,
      same_repository: !pull.forkSource,
      url: `${this.ref.url}/pullrequest/${number}`,
    };
  }

  async createPullRequest(input: PullRequestInput) {
    const pull = await requestJson<{ pullRequestId: number }>("Azure DevOps", "create the pull request", `${this.base}/pullrequests?api-version=7.1`, {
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
