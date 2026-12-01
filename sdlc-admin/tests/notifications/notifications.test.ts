import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { verifyBasicSecret, verifyGitHubSignature } from "../../src/webhooks/service.js";
import { buildMessage, toHtml } from "../../src/notifications/message.js";
import { validateTarget } from "../../src/notifications/senders.js";

test("channel targets must be the provider's own webhook host or valid email addresses", () => {
  assert.equal(validateTarget("slack", "https://hooks.slack.com/services/T/B/x"), "https://hooks.slack.com/services/T/B/x");
  assert.ok(validateTarget("teams", "https://prod-01.westus.logic.azure.com/workflows/abc"));
  assert.equal(validateTarget("gmail", "A@x.com; b@y.org"), "a@x.com,b@y.org");
  for (const [kind, target] of [
    ["slack", "https://evil.example.com/hook"],
    ["slack", "http://hooks.slack.com/services/x"],
    ["teams", "https://169.254.169.254/latest"],
    ["outlook", "not-an-email"],
  ] as const) {
    assert.throws(() => validateTarget(kind, target), Error, `${kind} ${target}`);
  }
});

test("fix-ready notifications carry branch, checks, test steps and acceptance criteria, HTML-escaped", () => {
  const message = buildMessage({
    event: "fix_ready",
    project: "Payments",
    ticket_id: "BUG-7325",
    ticket_title: "Login <button> disabled",
    ticket_url: "https://acme.atlassian.net/browse/BUG-7325",
    branch: "ai-fix/BUG-7325-login",
    base_branch: "dev",
    summary: "Re-enable the button after reset.",
    error: null,
    question: null,
    changes: { files: 3, added: 42, removed: 8 },
    checks: [{ name: "build", status: "passed" }, { name: "test", status: "passed" }],
    test_steps: ["git fetch origin", "git checkout ai-fix/BUG-7325-login"],
    acceptance_criteria: ["Button is enabled"],
    pr_url: null,
    run_url: "http://localhost:3000/runs/1",
  });
  assert.equal(message.subject, "Fix ready for review: BUG-7325, Login <button> disabled");
  assert.ok(message.lines.includes("Changes: 3 files (+42 / -8)"));
  assert.deepEqual(message.sections.map((section) => section.title), ["How to test", "Acceptance criteria to verify"]);
  assert.ok(toHtml(message).includes("Login &lt;button&gt; disabled"));
});

test("fix-ready notifications for edit-only runs say the fix is not verified", () => {
  const message = buildMessage({
    event: "fix_ready", project: "Payments", ticket_id: "BUG-1", ticket_title: "Typo", ticket_url: null, branch: "ai-fix/BUG-1",
    base_branch: "dev", summary: null, error: null, question: null, changes: null,
    checks: [{ name: "secret_scan", status: "passed" }, { name: "build_and_tests", status: "skipped" }],
    test_steps: [], acceptance_criteria: [], pr_url: null, run_url: "http://localhost:3000/runs/1",
  });
  assert.equal(message.subject, "Fix ready (not verified): BUG-1, Typo");
  assert.match(message.lines[0], /Not verified/);
});

test("webhook signatures and service-hook credentials are verified in constant time", () => {
  const body = Buffer.from('{"action":"closed"}');
  const signature = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;
  assert.ok(verifyGitHubSignature("s3cret", body, signature));
  assert.ok(!verifyGitHubSignature("other", body, signature));
  assert.ok(!verifyGitHubSignature("s3cret", Buffer.from("{}"), signature));
  assert.ok(verifyBasicSecret("hook-pass", `Basic ${Buffer.from("azure:hook-pass").toString("base64")}`));
  assert.ok(!verifyBasicSecret("hook-pass", `Basic ${Buffer.from("azure:wrong").toString("base64")}`));
});
