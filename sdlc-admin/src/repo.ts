import { execFile as execFileCallback } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { scanFiles } from "./secretscan.js";
import { isSafeBranchName } from "./utils.js";

const execFile = promisify(execFileCallback);
const credentialUrl = /(https:\/\/)[^@/\s]+@/g;

export class RepoError extends Error {}
export class PushRefused extends RepoError {}

/** Branch names the agent must never create or push to. */
export const alwaysProtected = new Set(["main", "master", "develop", "dev", "qa", "uat", "staging", "release", "production", "prod", "trunk", "HEAD"]);

export interface GitAuth {
  /** Full HTTP header, e.g. "Authorization: Bearer <token>". */
  header: string;
}

function redact(text: string): string {
  return text.replace(credentialUrl, "$1***@").replace(/(Authorization:\s*\w+\s+)\S+/gi, "$1***");
}

// Credentials reach git through GIT_CONFIG_* environment variables (git >= 2.31), so they never
// appear in the remote URL, .git/config, or the process command line.
function authEnv(auth?: GitAuth): Record<string, string> {
  if (!auth) return {};
  return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: auth.header };
}

export async function git(args: string[], cwd?: string, options: { auth?: GitAuth; timeoutMs?: number } = {}): Promise<string> {
  const command = args.find((arg, index) => !arg.startsWith("-") && args[index - 1] !== "-c") ?? "git";
  const timeout = options.timeoutMs ?? 300_000;
  try {
    const result = await execFile("git", args, {
      cwd,
      timeout,
      maxBuffer: 50 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "",
        GCM_INTERACTIVE: "never",
        GIT_LFS_SKIP_SMUDGE: "1",
        ...authEnv(options.auth),
      },
      encoding: "utf8",
    });
    return result.stdout;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    if (failure.killed) throw new RepoError(`git ${command} timed out after ${timeout / 1000}s`);
    throw new RepoError(`git ${command} failed: ${redact(failure.stderr ?? failure.message).slice(0, 800)}`);
  }
}

export async function cloneRepository(
  url: string,
  destination: string,
  options: { branch?: string; depth?: number; auth?: GitAuth } = {},
): Promise<void> {
  const args = ["clone", "--depth", String(options.depth ?? 1), "--single-branch", "--no-tags"];
  if (options.branch) args.push("--branch", options.branch);
  args.push(url, destination);
  await git(args, undefined, { auth: options.auth, timeoutMs: 900_000 });
}

export async function headSha(directory: string): Promise<string> {
  return (await git(["rev-parse", "HEAD"], directory)).trim();
}

export async function trackedFiles(directory: string): Promise<string[]> {
  return (await git(["ls-files", "-z"], directory)).split("\0").filter(Boolean);
}

export async function createBranch(directory: string, name: string): Promise<void> {
  if (!isSafeBranchName(name)) throw new PushRefused(`unsafe branch name: ${JSON.stringify(name)}`);
  if (alwaysProtected.has(name)) throw new PushRefused(`refusing to create a branch named ${JSON.stringify(name)}`);
  await git(["checkout", "-q", "-b", name], directory);
}

/** Working-tree changes (including untracked files), as repository-relative paths. */
export async function workingTreeChanges(directory: string): Promise<string[]> {
  const output = await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], directory);
  const paths: string[] = [];
  const entries = output.split("\0").filter(Boolean);
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.length <= 3) continue;
    paths.push(entry.slice(3));
    // Renames and copies are followed by the original path, which is not a separate change.
    if (entry[0] === "R" || entry[0] === "C") index++;
  }
  return paths;
}

export interface DiffStats {
  files: Array<{ path: string; added: number; removed: number }>;
  added: number;
  removed: number;
}

/** Line counts of uncommitted changes against HEAD, including new files. */
export async function diffStats(directory: string): Promise<DiffStats> {
  await git(["add", "-A", "--intent-to-add"], directory);
  const output = await git(["diff", "--numstat", "-z", "HEAD"], directory);
  const files: DiffStats["files"] = [];
  for (const line of output.split("\0").filter(Boolean)) {
    const [added, removed, ...rest] = line.split("\t");
    const file = rest.join("\t");
    if (!file) continue;
    files.push({ path: file, added: Number(added) || 0, removed: Number(removed) || 0 });
  }
  return {
    files,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
  };
}

export async function diffText(directory: string, maxChars = 200_000, file?: string): Promise<string> {
  const paths = file === undefined ? [] : ["--", file];
  await git(["--literal-pathspecs", "add", "-A", "--intent-to-add", ...paths], directory);
  return (await git(["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "HEAD", ...paths], directory)).slice(0, maxChars);
}

/** All uncommitted changes (new, edited and deleted files, binary included) as a patch against HEAD. */
export async function exportPatch(directory: string): Promise<string> {
  await git(["add", "-A"], directory);
  return git(["diff", "--cached", "--binary", "HEAD"], directory);
}

/** Applies a patch from exportPatch to the working tree; returns false (changing nothing) when it no longer applies. */
export async function applyPatch(directory: string, patch: string, scratchFile: string): Promise<boolean> {
  await writeFile(scratchFile, patch, "utf8");
  try {
    try {
      await git(["apply", "--check", "--whitespace=nowarn", scratchFile], directory);
    } catch {
      return false;
    }
    await git(["apply", "--whitespace=nowarn", scratchFile], directory);
    return true;
  } finally {
    await rm(scratchFile, { force: true });
  }
}

/** Discards every uncommitted change, including new files. */
export async function discardChanges(directory: string): Promise<void> {
  await git(["reset", "-q", "--hard", "HEAD"], directory);
  await git(["clean", "-fdq"], directory);
}

export async function stageAndCommit(
  directory: string,
  message: string,
  author = { name: "SDLC Agent", email: "sdlc-agent@noreply.local" },
): Promise<string | null> {
  if (!(await workingTreeChanges(directory)).length) return null;
  await git(["add", "-A"], directory);
  await git(["-c", `user.name=${author.name}`, "-c", `user.email=${author.email}`, "commit", "-q", "-m", message], directory);
  return headSha(directory);
}

export async function remoteHasBranch(directory: string, remoteUrl: string, branch: string, auth?: GitAuth): Promise<boolean> {
  return Boolean((await git(["ls-remote", "--heads", remoteUrl, `refs/heads/${branch}`], directory, { auth })).trim());
}

export async function updateReviewBranch(
  directory: string,
  remoteUrl: string,
  branch: string,
  options: { base: string; expectedHead: string; auth?: GitAuth },
): Promise<void> {
  if (!isSafeBranchName(branch) || alwaysProtected.has(branch) || branch === options.base) {
    throw new PushRefused("Refusing to update a protected or unsafe review branch");
  }
  if (!/^[0-9a-f]{40,64}$/i.test(options.expectedHead)) throw new PushRefused("Invalid expected review head");
  await git(["merge-base", "--is-ancestor", options.expectedHead, "HEAD"], directory);
  const changed = (await git(["diff", "--name-only", "-z", `${options.expectedHead}..HEAD`], directory)).split("\0").filter(Boolean);
  if (!changed.length) throw new PushRefused("Review follow-up produced no changes");
  const hits = await scanFiles(directory, changed);
  if (hits.length) throw new PushRefused("Secret scan blocked the review follow-up push");
  // The ancestry check prevents history rewrites; the lease atomically refuses a changed remote head.
  await git(["push", "-q", `--force-with-lease=refs/heads/${branch}:${options.expectedHead}`, remoteUrl, `HEAD:refs/heads/${branch}`], directory, { auth: options.auth });
}

/**
 * Pushes a new feature branch. Refuses protected branches, the base branch, existing remote branches
 * (never force-pushes) and any change the secret scanner flags. Returns the changed files.
 */
export async function pushBranch(
  directory: string,
  remoteUrl: string,
  branch: string,
  options: { base: string; protectedBranches?: Iterable<string>; auth?: GitAuth },
): Promise<string[]> {
  if (!branch) throw new PushRefused("no branch to push");
  if (!isSafeBranchName(branch)) throw new PushRefused(`unsafe branch name: ${JSON.stringify(branch)}`);
  const blocked = new Set([...alwaysProtected, options.base, ...(options.protectedBranches ?? [])]);
  if (blocked.has(branch)) {
    throw new PushRefused(`refusing to push to ${JSON.stringify(branch)}: changes must land through a pull request`);
  }
  if (await remoteHasBranch(directory, remoteUrl, branch, options.auth)) {
    throw new PushRefused(`branch ${JSON.stringify(branch)} already exists on the remote`);
  }
  const changed = (await git(["diff", "--name-only", "-z", `${options.base}...HEAD`], directory)).split("\0").filter(Boolean);
  if (!changed.length) throw new PushRefused("branch has no changes relative to the base");
  const hits = await scanFiles(directory, changed);
  if (hits.length) {
    throw new PushRefused(`secret scan blocked the push: ${hits.slice(0, 10).map((hit) => `${hit.file_path}:${hit.line}: possible ${hit.kind}`).join("; ")}`);
  }
  await git(["push", "-q", remoteUrl, `refs/heads/${branch}:refs/heads/${branch}`], directory, { auth: options.auth });
  return changed;
}
