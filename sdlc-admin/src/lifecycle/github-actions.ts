import { z } from "zod";
import { AppError } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import type { RepositoryRef } from "../scm/repository-url.js";

const runSchema = z.object({
  id: z.number().int().positive().safe(),
  workflow_id: z.number().int().positive().safe(),
  event: z.string(),
  display_title: z.string(),
  head_sha: z.string(),
  status: z.enum(["queued", "waiting", "requested", "pending", "in_progress", "completed"]),
  conclusion: z.string().nullable(),
});

export class GitHubActions {
  private readonly base: string;
  private readonly headers: Record<string, string>;
  readonly repositoryUrl: string;

  constructor(
    ref: RepositoryRef,
    token: string,
    private readonly fetchImpl?: FetchLike,
  ) {
    if (ref.provider !== "github") throw new AppError(412, "Delivery workflows currently support GitHub Actions only");
    this.base = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}`;
    this.repositoryUrl = ref.url;
    this.headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10" };
  }

  private async request(path: string, json?: unknown): Promise<unknown> {
    return requestJson("GitHub Actions", "manage the approved delivery workflow", `${this.base}${path}`, {
      headers: this.headers,
      json,
      fetchImpl: this.fetchImpl,
    });
  }

  async workflow(name: string) {
    const result = z
      .object({ id: z.number().int().positive().safe(), state: z.string() })
      .parse(await this.request(`/actions/workflows/${encodeURIComponent(name)}`));
    if (result.state !== "active") throw new AppError(409, "The configured delivery workflow is not active");
    return result;
  }

  async assertReachableCommit(sha: string, branch: string): Promise<void> {
    const result = z.object({ status: z.string() }).parse(await this.request(`/compare/${sha}...${encodeURIComponent(branch)}`));
    if (result.status !== "ahead" && result.status !== "identical") {
      throw new AppError(409, "Delivery commit must already be on the project's base-branch history");
    }
  }

  async dispatch(workflow: string, ref: string, inputs: Record<string, string>): Promise<string> {
    const result = await this.request(`/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, { ref, inputs });
    const parsed = z.object({ workflow_run_id: z.number().int().positive().safe() }).safeParse(result);
    if (!parsed.success) throw new AppError(502, "GitHub did not return a workflow run ID; check Actions before creating another request");
    return String(parsed.data.workflow_run_id);
  }

  async run(id: string) {
    if (!/^[1-9]\d*$/.test(id)) throw new AppError(400, "Invalid workflow run ID");
    return runSchema.parse(await this.request(`/actions/runs/${id}`));
  }

  async findRun(workflow: string, ref: string, actionId: string): Promise<string | null> {
    const result = z
      .object({ workflow_runs: z.array(runSchema) })
      .parse(
        await this.request(`/actions/workflows/${encodeURIComponent(workflow)}/runs?event=workflow_dispatch&branch=${encodeURIComponent(ref)}&per_page=100`),
      );
    const matches = result.workflow_runs.filter((run) => run.display_title === `SDLC ${actionId}` && String(run.workflow_id) === workflow);
    if (matches.length > 1) throw new AppError(409, "Multiple workflow runs match this request; reconcile them in GitHub Actions");
    return matches[0] ? String(matches[0].id) : null;
  }
}
