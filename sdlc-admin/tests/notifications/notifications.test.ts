import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { verifyBasicSecret, verifyGitHubSignature } from "../../src/webhooks/service.js";
import { buildMessage, toHtml, toText } from "../../src/notifications/message.js";
import { deliver, sendResend, validateTarget, type ResendMailOptions, type ResendSmtpOptions } from "../../src/notifications/senders.js";
import { safeLogText, safeUrl } from "../../src/observability/redact.js";
import { settings } from "../../src/config.js";

test("channel targets must be the provider's own webhook host or valid email addresses", () => {
  assert.equal(validateTarget("slack", "https://hooks.slack.com/services/T/B/x"), "https://hooks.slack.com/services/T/B/x");
  assert.ok(validateTarget("teams", "https://prod-01.westus.logic.azure.com/workflows/abc"));
  assert.equal(validateTarget("gmail", "A@x.com; b@y.org"), "a@x.com,b@y.org");
  assert.equal(validateTarget("resend", "A@x.com; b@y.org"), "a@x.com,b@y.org");
  assert.equal(validateTarget("telegram", "123456789"), "123456789");
  for (const [kind, target] of [
    ["slack", "https://evil.example.com/hook"],
    ["slack", "http://hooks.slack.com/services/x"],
    ["slack", "https://user:password@hooks.slack.com/services/x"],
    ["slack", "https://hooks.slack.com:8443/services/x"],
    ["teams", "https://169.254.169.254/latest"],
    ["outlook", "not-an-email"],
    ["resend", "not-an-email"],
    ["telegram", "-123456789"],
    ["telegram", "@somebody"],
  ] as const) {
    assert.throws(() => validateTarget(kind, target), Error, `${kind} ${target}`);
  }
});

test("notification credentials in provider URL paths are redacted from logs and error text", () => {
  const urls = ["https://api.telegram.org/bot12345:very-secret/sendMessage", "https://hooks.slack.com/services/team/bot/very-secret"];
  for (const url of urls) {
    assert.ok(!safeUrl(url).includes("very-secret"));
    assert.ok(!safeLogText(`Provider rejected ${url}?token=also-secret`).includes("very-secret"));
    assert.ok(!safeLogText(`Provider rejected ${url}?token=also-secret`).includes("also-secret"));
  }
});

test("Telegram delivery is plain text, bounded, and rejects API errors even with HTTP 200", async () => {
  const original = settings.TELEGRAM_BOT_TOKEN;
  settings.TELEGRAM_BOT_TOKEN = "12345:test-token";
  try {
    const message = { subject: "A test", lines: ["<literal> " + "x".repeat(5000)], sections: [], links: [] };
    let payload: Record<string, unknown> | undefined;
    await deliver("telegram", "123456789", message, async (_url, init) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ ok: true, result: { message_id: 1 } });
    });
    assert.equal(payload?.chat_id, "123456789");
    assert.equal(typeof payload?.text, "string");
    assert.ok(String(payload?.text).length <= 4096);
    assert.match(String(payload?.text), /<literal>/);
    assert.equal(payload?.parse_mode, undefined);
    await deliver("telegram", "123456789", { ...message, lines: ["x".repeat(3991) + "\uD83D\uDE80"] }, async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { text: string };
      assert.equal(body.text.length, 3999);
      assert.ok(!/[\uD800-\uDBFF]$/.test(body.text));
      return Response.json({ ok: true, result: { message_id: 2 } });
    });
    await assert.rejects(deliver("telegram", "123456789", message, async () => Response.json({
      ok: false, error_code: 403, description: "bot was blocked",
    })), /Telegram rejected sendMessage \(403\)/);
  } finally { settings.TELEGRAM_BOT_TOKEN = original; }
});

test("Resend sends multipart email over its authenticated TLS SMTP endpoint and closes the transport", async () => {
  const originalKey = settings.RESEND_API_KEY;
  const originalFrom = settings.RESEND_FROM_EMAIL;
  settings.RESEND_API_KEY = "test-resend-key";
  settings.RESEND_FROM_EMAIL = "SDLC Agent <mail@example.test>";
  const message = { subject: "Verify <account>", lines: ["Hello <there>"], sections: [], links: [{ title: "Verify", url: "https://app.example.test/verify" }] };
  let smtpOptions: ResendSmtpOptions | undefined;
  let sentMessage: ResendMailOptions | undefined;
  let closed = false;
  try {
    await sendResend(["person@example.test"], message, (options) => {
      smtpOptions = options;
      return {
        sendMail: async (sent) => { sentMessage = sent; },
        close: () => { closed = true; },
      };
    });
    assert.deepEqual(smtpOptions, {
      host: "smtp.resend.com", port: 465, secure: true,
      auth: { user: "resend", pass: "test-resend-key" },
    });
    assert.deepEqual(sentMessage, {
      from: "SDLC Agent <mail@example.test>",
      to: ["person@example.test"],
      subject: message.subject,
      text: toText(message),
      html: toHtml(message),
    });
    assert.equal(closed, true);
  } finally {
    settings.RESEND_API_KEY = originalKey;
    settings.RESEND_FROM_EMAIL = originalFrom;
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
