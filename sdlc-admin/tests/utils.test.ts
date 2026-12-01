import assert from "node:assert/strict";
import test from "node:test";
import { commitSubject, fixBranchName, isSafeBranchName, renderBranchName, shortId, slugify } from "../src/utils.js";

test("prompt text is reduced to a safe branch slug", () => {
  assert.equal(slugify("Add retry & backoff (Stripe!)"), "add-retry-backoff-stripe");
  assert.equal(slugify("!!!"), "change");
  assert.equal(
    renderBranchName("feat/{{run_id}}-{{slug}}", {
      run_id: "ab12cd34",
      slug: slugify("../../etc/passwd --upload-pack=evil"),
    }),
    "feat/ab12cd34-etc-passwd-upload-pack-evil",
  );
});

test("unknown template variables collapse without creating invalid separators", () => {
  const branch = renderBranchName("feat/{{jira_key}}-{{slug}}", { slug: "add-retry" });
  assert.equal(branch, "feat/add-retry");
  assert.equal(isSafeBranchName(branch), true);
});

test("unsafe branch names are refused", () => {
  for (const branch of ["-leading", "a..b", "has space", "ref@{0}", "ends.lock", "a/"]) {
    assert.equal(isSafeBranchName(branch), false, branch);
  }
});

test("shortId removes UUID separators", () => {
  assert.equal(shortId("3f2b1a90-1111-2222"), "3f2b1a90");
});

test("fix branches are <prefix>/<ticket> by ticket type, and commit subjects are short", () => {
  assert.equal(fixBranchName("SCRUM-2", "Story"), "feature/SCRUM-2");
  assert.equal(fixBranchName("BUG-7", "Bug"), "bugfix/BUG-7");
  assert.equal(fixBranchName("BUG-7", "Bug", 2), "bugfix/BUG-7-2");
  assert.equal(fixBranchName("12", null, 1, { bug: "hotfix", feature: "feat" }), "feat/12");
  assert.ok(isSafeBranchName(fixBranchName("SCRUM-2", "Task")));
  assert.equal(commitSubject("SCRUM-2", "Add Google SSO login button", "Long title"), "SCRUM-2: Add Google SSO login button");
  assert.equal(commitSubject("SCRUM-2", undefined, ' Add "Continue with Google" SSO button to the login page'), "SCRUM-2: Add Continue with Google SSO");
});