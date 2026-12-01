import assert from "node:assert/strict";
import test from "node:test";
import { isSafeBranchName, renderBranchName, shortId, slugify } from "../src/utils.js";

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
