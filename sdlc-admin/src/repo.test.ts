import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import {
  cloneRepository,
  createBranch,
  profileRepository,
  pushBranch,
  PushRefused,
  stageAndCommit,
} from "./repo.js";

const execFile = promisify(execFileCallback);

async function git(directory: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFile("git", args, { cwd: directory, encoding: "utf8" });
  return stdout;
}

async function fixture(): Promise<{ root: string; origin: string; checkout: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-repo-test-"));
  const origin = path.join(root, "origin.git");
  await mkdir(origin);
  await git(origin, "init", "-q", "--bare", "-b", "main");
  const seed = path.join(root, "seed");
  await mkdir(seed);
  await git(seed, "init", "-q", "-b", "main");
  await writeFile(path.join(seed, "package.json"), "{}");
  await mkdir(path.join(seed, "tests"));
  await writeFile(path.join(seed, "tests", "client.test.ts"), "test");
  await git(seed, "add", "-A");
  await git(seed, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "initial");
  await git(seed, "push", "-q", origin, "main");
  const checkout = path.join(root, "checkout");
  await cloneRepository(origin, checkout, { branch: "main" });
  return { root, origin, checkout };
}

test("repository profile selects a lockfile-specific test command", async () => {
  const { checkout } = await fixture();
  await writeFile(path.join(checkout, "pnpm-lock.yaml"), "");
  await git(checkout, "add", "pnpm-lock.yaml");
  await git(checkout, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "lockfile");
  const profile = await profileRepository(checkout);
  assert.equal(profile.build_system, "pnpm");
  assert.equal(profile.test_command, "pnpm test");
});

test("push guard blocks protected branches and credential-bearing changes", async () => {
  const { origin, checkout } = await fixture();
  await assert.rejects(
    pushBranch(checkout, origin, "main", { base: "main" }),
    (error: unknown) => error instanceof PushRefused && error.message.includes("pull request"),
  );
  await createBranch(checkout, "feat/leaked-key");
  await writeFile(path.join(checkout, "config.ts"), 'const key = "AKIAIOSFODNN7EXAMPLE";\n');
  await stageAndCommit(checkout, "add config");
  await assert.rejects(
    pushBranch(checkout, origin, "feat/leaked-key", { base: "main" }),
    (error: unknown) => error instanceof PushRefused &&
      error.message.includes("secret scan") &&
      !error.message.includes("AKIAIOSFODNN7EXAMPLE"),
  );
});
