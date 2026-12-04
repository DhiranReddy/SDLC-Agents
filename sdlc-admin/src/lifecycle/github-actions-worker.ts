import { z } from "zod";
import { AppError } from "../errors.js";
import { send, type FetchLike } from "../http.js";

export interface GitHubActionsWorkerOptions {
  token: string;
  repository: string;
  workflow: string;
  ref: string;
  fetchImpl?: FetchLike;
}

export async function dispatchGitHubActionsWorker(jobId: number, options: GitHubActionsWorkerOptions): Promise<void> {
  if (!Number.isSafeInteger(jobId) || jobId < 1) throw new AppError(400, "Invalid worker job ID");
  const repository = z
    .string()
    .regex(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/)
    .safeParse(options.repository);
  if (!repository.success) throw new AppError(503, "GitHub Actions worker repository must be owner/repository");
  if (!options.token) throw new AppError(503, "GitHub Actions worker token is not configured");
  if (!options.workflow || !options.ref) throw new AppError(503, "GitHub Actions worker workflow and ref must be configured");

  const separator = repository.data.indexOf("/");
  const owner = repository.data.slice(0, separator);
  const name = repository.data.slice(separator + 1);
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/actions/workflows/${encodeURIComponent(options.workflow)}/dispatches`;
  await send("GitHub Actions", url, {
    headers: {
      Authorization: `Bearer ${options.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10",
    },
    json: { ref: options.ref, inputs: { job_id: String(jobId) } },
    fetchImpl: options.fetchImpl,
  });
}
