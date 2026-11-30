import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { scanFiles } from "./secretscan.js";
import { isSafeBranchName } from "./utils.js";

const execFile = promisify(execFileCallback);
const credentialUrl = /(https:\/\/)[^@/\s]+@/g;
const gitEnv = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  GCM_INTERACTIVE: "never",
};

const languages: Record<string, string> = {
  ".py": "python", ".ts": "typescript", ".tsx": "typescript", ".js": "javascript",
  ".jsx": "javascript", ".java": "java", ".kt": "kotlin", ".go": "go", ".rs": "rust",
  ".rb": "ruby", ".php": "php", ".cs": "csharp", ".swift": "swift", ".scala": "scala",
  ".c": "c", ".h": "c", ".cc": "cpp", ".cpp": "cpp", ".hpp": "cpp", ".sql": "sql",
};

const buildSystems: Array<[string, string, string]> = [
  ["pnpm-lock.yaml", "pnpm", "pnpm test"],
  ["yarn.lock", "yarn", "yarn test"],
  ["package-lock.json", "npm", "npm test"],
  ["uv.lock", "uv", "uv run pytest"],
  ["poetry.lock", "poetry", "poetry run pytest"],
  ["Cargo.toml", "cargo", "cargo test"],
  ["go.mod", "go", "go test ./..."],
  ["pom.xml", "maven", "mvn -q test"],
  ["build.gradle.kts", "gradle", "./gradlew test"],
  ["build.gradle", "gradle", "./gradlew test"],
  ["Gemfile", "bundler", "bundle exec rspec"],
  ["composer.json", "composer", "composer test"],
  ["pyproject.toml", "python", "pytest"],
  ["requirements.txt", "pip", "pytest"],
  ["package.json", "npm", "npm test"],
  ["Makefile", "make", "make test"],
];

export class RepoError extends Error {}
export class PushRefused extends RepoError {}

export const alwaysProtected = new Set(["main", "master", "develop", "trunk", "HEAD"]);

export interface RepoProfile {
  languages: string[];
  primary_language: string | null;
  build_system: string | null;
  test_command: string | null;
  file_count: number;
  size_mb: number;
  has_tests: boolean;
  config_files: string[];
}

function redact(text: string): string {
  return text.replace(credentialUrl, "$1***@");
}

export async function git(args: string[], cwd?: string, timeout = 300_000): Promise<string> {
  const command = args[0] ?? "unknown";
  try {
    const result = await execFile("git", args, {
      cwd,
      timeout,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, ...gitEnv },
      encoding: "utf8",
    });
    return result.stdout;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    if (failure.killed) throw new RepoError(`git ${command} timed out after ${timeout / 1000}s`);
    throw new RepoError(`git ${command} failed: ${redact(failure.stderr ?? failure.message).slice(0, 500)}`);
  }
}

export async function cloneRepository(
  url: string,
  destination: string,
  options: { branch?: string; depth?: number } = {},
): Promise<void> {
  const args = ["clone", "--depth", String(options.depth ?? 1), "--single-branch", "--no-tags"];
  if (options.branch) args.push("--branch", options.branch);
  args.push(url, destination);
  await git(args);
}

export async function headSha(directory: string): Promise<string> {
  return (await git(["rev-parse", "HEAD"], directory)).trim();
}

export async function trackedFiles(directory: string): Promise<string[]> {
  return (await git(["ls-files", "-z"], directory)).split("\0").filter(Boolean);
}

async function directorySize(directory: string): Promise<number> {
  let total = 0;
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop()!;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(target);
      else if (entry.isFile()) total += (await lstat(target)).size;
    }
  }
  return total;
}

export async function profileRepository(directory: string, files?: string[]): Promise<RepoProfile> {
  const names = files ?? await trackedFiles(directory);
  const counts = new Map<string, number>();
  for (const name of names) {
    const language = languages[path.extname(name).toLowerCase()];
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort(([a, ac], [b, bc]) => bc - ac || a.localeCompare(b));
  const topLevel = new Set(names.filter((name) => !name.includes("/")));
  const matched = buildSystems.find(([marker]) => topLevel.has(marker));
  const hasTests = names.some((name) =>
    ["test/", "tests/", "spec/", "_test.", ".test.", ".spec."].some((part) => name.toLowerCase().includes(part)),
  );
  return {
    languages: ranked.map(([language]) => language),
    primary_language: ranked[0]?.[0] ?? null,
    build_system: matched?.[1] ?? null,
    test_command: hasTests ? matched?.[2] ?? null : null,
    file_count: names.length,
    size_mb: Math.round((await directorySize(directory) / 1_048_576) * 100) / 100,
    has_tests: hasTests,
    config_files: [...topLevel].filter((name) => buildSystems.some(([marker]) => marker === name)).sort(),
  };
}

export async function cloneAndProfile(
  url: string,
  destination: string,
  options: { branch?: string; maxMb?: number } = {},
): Promise<{ sha: string; profile: RepoProfile }> {
  await cloneRepository(url, destination, { branch: options.branch });
  const sha = await headSha(destination);
  const result = await profileRepository(destination);
  if (result.size_mb > (options.maxMb ?? 512)) {
    throw new RepoError(`repository is ${result.size_mb}MB, over the ${options.maxMb ?? 512}MB limit for a run`);
  }
  console.info("Cloned repository profile", {
    file_count: result.file_count,
    size_mb: result.size_mb,
    primary_language: result.primary_language,
    build_system: result.build_system,
  });
  return { sha, profile: result };
}

export async function currentBranch(directory: string): Promise<string> {
  return (await git(["rev-parse", "--abbrev-ref", "HEAD"], directory)).trim();
}

export async function createBranch(directory: string, name: string): Promise<void> {
  if (!isSafeBranchName(name)) throw new PushRefused(`unsafe branch name: ${JSON.stringify(name)}`);
  if (alwaysProtected.has(name)) throw new PushRefused(`refusing to create a branch named ${JSON.stringify(name)}`);
  await git(["checkout", "-b", name], directory);
}

export async function workingTreeChanges(directory: string): Promise<string[]> {
  const output = await git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], directory);
  return output.split("\0").filter((entry) => entry.length > 3).map((entry) => entry.slice(3));
}

export async function filesChangedSince(directory: string, base: string): Promise<string[]> {
  return (await git(["diff", "--name-only", "-z", `${base}...HEAD`], directory)).split("\0").filter(Boolean);
}

export async function stageAndCommit(
  directory: string,
  message: string,
  authorName = "Agentic SDLC",
  authorEmail = "noreply@agentic-sdlc.local",
): Promise<string | null> {
  if (!(await workingTreeChanges(directory)).length) return null;
  await git(["add", "-A"], directory);
  await git([
    "-c", `user.name=${authorName}`,
    "-c", `user.email=${authorEmail}`,
    "commit", "-m", message,
  ], directory);
  return headSha(directory);
}

export async function remoteHasBranch(directory: string, remoteUrl: string, branch: string): Promise<boolean> {
  return Boolean((await git(["ls-remote", "--heads", remoteUrl, `refs/heads/${branch}`], directory)).trim());
}

export async function pushBranch(
  directory: string,
  remoteUrl: string,
  branch: string,
  options: { base: string; protectedBranches?: ReadonlySet<string> },
): Promise<void> {
  if (!branch) throw new PushRefused("no branch to push");
  if (!isSafeBranchName(branch)) throw new PushRefused(`unsafe branch name: ${JSON.stringify(branch)}`);
  const blocked = new Set([...alwaysProtected, options.base, ...(options.protectedBranches ?? [])]);
  if (blocked.has(branch)) {
    throw new PushRefused(`refusing to push to ${JSON.stringify(branch)}: changes must land through a pull request`);
  }
  if (await remoteHasBranch(directory, remoteUrl, branch)) {
    throw new PushRefused(`branch ${JSON.stringify(branch)} already exists on the remote`);
  }
  const changed = await filesChangedSince(directory, options.base);
  if (!changed.length) throw new PushRefused("branch has no changes relative to the base");
  const hits = await scanFiles(directory, changed);
  if (hits.length) {
    throw new PushRefused(`secret scan blocked the push: ${hits.slice(0, 10).map((hit) => `${hit.file_path}:${hit.line}: possible ${hit.kind}`).join("; ")}`);
  }
  await git(["push", "--set-upstream", remoteUrl, `refs/heads/${branch}`], directory);
  console.info(`Pushed ${branch} (${changed.length} files changed)`);
}
