import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { applyPatch, cloneRepository, createBranch, diffStats, diffText, discardChanges, exportPatch, pushBranch, PushRefused, stageAndCommit, updateReviewBranch, workingTreeChanges } from "../src/repo.js";
import { captureLiveDiff } from "../src/runs/review.js";

const execFile = promisify(execFileCallback);
const root = (origin: string) => path.dirname(origin);

async function git(directory: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFile("git", args, { cwd: directory, encoding: "utf8" });
  return stdout;
}

async function fixture(): Promise<{ origin: string; checkout: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-repo-test-"));
  const origin = path.join(root, "origin.git");
  await mkdir(origin);
  await git(origin, "init", "-q", "--bare", "-b", "dev");
  const seed = path.join(root, "seed");
  await mkdir(seed);
  await git(seed, "init", "-q", "-b", "dev");
  await writeFile(path.join(seed, "app.py"), "def add(a, b):\n    return a - b\n");
  await git(seed, "add", "-A");
  await git(seed, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "initial");
  await git(seed, "push", "-q", origin, "dev");
  const checkout = path.join(root, "checkout");
  await cloneRepository(origin, checkout, { branch: "dev" });
  return { origin, checkout };
}

test("per-file live diffs capture saves, creations, deletions and reversions without including unrelated files", async () => {
  const { origin, checkout } = await fixture();
  try {
    await writeFile(path.join(checkout, "app.py"), "def add(a, b):\n    return a + b\n");
    await writeFile(path.join(checkout, "unrelated.py"), "private_unrelated_content\n");
    let diff = captureLiveDiff(await diffText(checkout, 512 * 1024 + 1, "app.py"));
    assert.deepEqual(diff.files.map((file) => file.path), ["app.py"]);
    assert.ok(diff.files[0].lines.some((line) => line.kind === "added" && line.text.includes("a + b")));
    assert.doesNotMatch(JSON.stringify(diff), /unrelated/);
    await writeFile(path.join(checkout, "new.py"), "created = True\n");
    diff = captureLiveDiff(await diffText(checkout, 512 * 1024 + 1, "new.py"));
    assert.ok(diff.files[0].lines.some((line) => line.kind === "added" && line.new_line === 1));
    await rm(path.join(checkout, "app.py"));
    diff = captureLiveDiff(await diffText(checkout, 512 * 1024 + 1, "app.py"));
    assert.ok(diff.files[0].lines.some((line) => line.kind === "removed" && line.old_line === 1));
    await writeFile(path.join(checkout, "app.py"), "def add(a, b):\n    return a - b\n");
    assert.deepEqual(captureLiveDiff(await diffText(checkout, 512 * 1024 + 1, "app.py")).files, []);
  } finally {
    await rm(root(origin), { recursive: true, force: true });
  }
});

test("feature branches are pushed from the base branch; protected branches and leaked secrets are refused", async () => {
  const { origin, checkout } = await fixture();
  await assert.rejects(pushBranch(checkout, origin, "dev", { base: "dev" }), PushRefused);

  await createBranch(checkout, "ai-fix/BUG-1-add");
  await writeFile(path.join(checkout, "app.py"), "def add(a, b):\n    return a + b\n");
  await writeFile(path.join(checkout, "test_app.py"), "from app import add\n\ndef test_add():\n    assert add(1, 2) == 3\n");
  assert.deepEqual((await workingTreeChanges(checkout)).sort(), ["app.py", "test_app.py"]);
  const stats = await diffStats(checkout);
  assert.deepEqual(stats.files.map((file) => file.path).sort(), ["app.py", "test_app.py"]);
  assert.equal(stats.added, 5);
  await stageAndCommit(checkout, "fix add");
  assert.deepEqual((await pushBranch(checkout, origin, "ai-fix/BUG-1-add", { base: "dev" })).sort(), ["app.py", "test_app.py"]);
  assert.match(await git(root(origin), `--git-dir=${origin}`, "branch", "--list"), /ai-fix\/BUG-1-add/);
  await assert.rejects(pushBranch(checkout, origin, "ai-fix/BUG-1-add", { base: "dev" }), /already exists/);

  await createBranch(checkout, "ai-fix/BUG-2-key");
  await writeFile(path.join(checkout, "config.py"), 'KEY = "AKIAIOSFODNN7EXAMPLE"\n');
  await stageAndCommit(checkout, "add config");
  await assert.rejects(
    pushBranch(checkout, origin, "ai-fix/BUG-2-key", { base: "dev" }),
    (error: unknown) => error instanceof PushRefused && error.message.includes("secret scan") && !error.message.includes("AKIAIOSFODNN7EXAMPLE"),
  );
});

test("a saved fix patch re-applies edits, new files and deletions to a fresh checkout, and refuses a conflicting tree", async () => {
  const { checkout } = await fixture();
  await writeFile(path.join(checkout, "app.py"), "def add(a, b):\n    return a + b\n");
  await writeFile(path.join(checkout, "test_app.py"), "from app import add\n\ndef test_add():\n    assert add(1, 2) == 3\n");
  const patch = await exportPatch(checkout);
  await discardChanges(checkout);
  assert.deepEqual(await workingTreeChanges(checkout), []);

  const scratch = path.join(root(checkout), "resume.patch");
  assert.equal(await applyPatch(checkout, patch, scratch), true);
  assert.equal((await readFile(path.join(checkout, "app.py"), "utf8")).replace(/\r\n/g, "\n"), "def add(a, b):\n    return a + b\n");
  assert.match(await readFile(path.join(checkout, "test_app.py"), "utf8"), /def test_add/);

  await discardChanges(checkout);
  await writeFile(path.join(checkout, "app.py"), "something else entirely\n");
  assert.equal(await applyPatch(checkout, patch, scratch), false);
  assert.equal(await readFile(path.join(checkout, "app.py"), "utf8"), "something else entirely\n");
  await rm(scratch, { force: true });
});

test("review branch updates reject a stale remote head and never rewrite existing history", async () => {
  const { origin, checkout } = await fixture();
  try {
    await createBranch(checkout, "feature/review");
    const initial = (await git(checkout, "rev-parse", "HEAD")).trim();
    await git(checkout, "push", "-q", origin, "feature/review");
    await writeFile(path.join(checkout, "app.py"), "def add(a, b):\n    return a + b\n");
    const first = await stageAndCommit(checkout, "review fix");
    assert.ok(first);
    await updateReviewBranch(checkout, origin, "feature/review", { base: "dev", expectedHead: initial });
    await writeFile(path.join(checkout, "extra.py"), "value = 1\n");
    await stageAndCommit(checkout, "second review fix");
    await assert.rejects(updateReviewBranch(checkout, origin, "feature/review", { base: "dev", expectedHead: initial }), /stale info|rejected/);
    assert.equal((await git(root(origin), `--git-dir=${origin}`, "rev-parse", "refs/heads/feature/review")).trim(), first);
    await assert.rejects(updateReviewBranch(checkout, origin, "dev", { base: "dev", expectedHead: first }), /protected/);
    await git(checkout, "checkout", "-q", "--detach", initial);
    await assert.rejects(updateReviewBranch(checkout, origin, "feature/review", { base: "dev", expectedHead: first }), /merge-base/);
    assert.equal((await git(root(origin), `--git-dir=${origin}`, "rev-parse", "refs/heads/feature/review")).trim(), first);
  } finally {
    await rm(root(origin), { recursive: true, force: true });
  }
});