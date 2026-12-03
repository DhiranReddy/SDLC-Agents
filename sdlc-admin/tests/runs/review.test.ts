import assert from "node:assert/strict";
import { test } from "node:test";
import type { SubmittedFix } from "../../src/agent/servers/fix.js";
import { captureReviewDiff, requirementsEvidence } from "../../src/runs/review.js";

test("review snapshots preserve per-hunk line numbers, quoted paths and binary metadata without binary contents", () => {
  const result = captureReviewDiff([
    'diff --git "a/caf\\303\\251 file.ts" "b/caf\\303\\251 file.ts"',
    '--- "a/caf\\303\\251 file.ts"', '+++ "b/caf\\303\\251 file.ts"',
    "@@ -7,2 +7,3 @@ function sample()",
    " unchanged", "-old", "+new", "+extra",
    "diff --git a/image.png b/image.png", "GIT binary patch", "literal 4", "BINARY_PAYLOAD",
    "diff --git a/a/old.ts b/b/new.ts", "similarity index 100%", "rename from a/old.ts", "rename to b/new.ts",
    "",
  ].join("\n"));
  assert.equal(result.truncated, false);
  assert.equal(result.files[0].path, "café file.ts");
  assert.deepEqual(result.files[0].lines.slice(1).map(({ kind, old_line, new_line }) => ({ kind, old_line, new_line })), [
    { kind: "context", old_line: 7, new_line: 7 },
    { kind: "removed", old_line: 8, new_line: null },
    { kind: "added", old_line: null, new_line: 8 },
    { kind: "added", old_line: null, new_line: 9 },
  ]);
  assert.equal(result.files[1].binary, true);
  assert.equal(result.files[2].previous_path, "a/old.ts");
  assert.equal(result.files[2].path, "b/new.ts");
  assert.equal(JSON.stringify(result).includes("BINARY_PAYLOAD"), false);
});

test("review snapshots redact removed credentials and bound both file and byte backlogs explicitly", () => {
  const token = "ghp_" + "x".repeat(36);
  const patch = `diff --git a/config b/config\n--- a/config\n+++ b/config\n@@ -1,2 +1 @@\n-${token}\n-password=old-secret\n+safe=true\n`;
  const review = captureReviewDiff(patch);
  assert.equal(JSON.stringify(review).includes(token), false);
  assert.equal(JSON.stringify(review).includes("old-secret"), false);
  assert.match(review.files[0].lines[1].text, /REDACTED/);
  const files = captureReviewDiff(Array.from({ length: 101 }, (_, index) => `diff --git a/${index} b/${index}`).join("\n"));
  assert.equal(files.files.length, 100);
  assert.equal(files.truncated, true);
  assert.equal(captureReviewDiff(patch + " ".repeat(512 * 1024)).truncated, true);
  const lines = captureReviewDiff(patch + "+extra\n".repeat(6000));
  assert.equal(lines.truncated, true);
  assert.ok(lines.files[0].lines.length <= 5001);
});

test("requirements retain omitted original criteria and distinguish claims, unmet work and checked references", () => {
  const submitted: SubmittedFix = {
    root_cause: "Fixture", summary: "Fixture", regression_tests: ["calc.test.ts"], test_instructions: "Run tests",
    acceptance_criteria: [
      { criterion: "2 + 3 = 5", how_met: "Correct addition", implementation_paths: ["calc.ts", "invented.ts"], test_paths: ["calc.test.ts", "invented.test.ts"] },
      { criterion: "Keep API", how_met: "Claim without evidence", implementation_paths: ["invented.ts"] },
      { criterion: "Support offline", how_met: "Not implemented", status: "not_met" },
    ],
  };
  const criteria = "1. 2 + 3 = 5\n- Keep API\nSupport offline\nCover invalid inputs";
  const result = requirementsEvidence(criteria, submitted, [{ path: "calc.ts" }, { path: "calc.test.ts" }], [{ name: "test", status: "passed" }]);
  assert.deepEqual(result.items.map((item) => item.status), ["evidence_recorded", "claimed", "not_met", "unaddressed"]);
  assert.deepEqual(result.items[0].implementation_paths, ["calc.ts"]);
  assert.deepEqual(result.items[0].test_paths, ["calc.test.ts"]);
  for (const status of ["failed", "skipped"]) {
    const failed = requirementsEvidence(criteria, submitted, [{ path: "calc.ts" }, { path: "calc.test.ts" }], [{ name: "test", status }]);
    assert.equal(failed.items[0].status, "claimed", "Unsuccessful or skipped commands cannot corroborate a claim");
  }
  assert.deepEqual(requirementsEvidence(null, null, [], []).items, []);
});
