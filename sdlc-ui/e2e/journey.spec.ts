import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { e2e } from "./env";

// One journey through the product with the fake model provider (AGENT_PROVIDER=fake on the API):
// sign in -> skip onboarding -> chat with a streamed reply -> start a fix run from chat -> open the run.
test.describe.configure({ mode: "serial" });

const RUN_STATUS = /^(Queued|Cloning|Preparing|Fixing|Verifying|Pushing|Needs input|Prepared \(waiting for push\)|Ready to test|Failed|Cancelled|PR raised|Merged|Closed)$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

test.beforeEach(async ({ page }) => {
  // Seeded OAuth credentials are synthetic; do not call live repository providers.
  await page.route(`${e2e.apiURL}/connections/*/repositories`, (route) =>
    route.fulfill({ json: { items: [], truncated: false, manage_access_url: null } }),
  );
});

async function signIn(page: Page) {
  await page.goto("/login");
  await checkAccessibility(page);
  await page.getByRole("tab", { name: "Create account" }).click();
  await checkAccessibility(page);
  await page.getByRole("tab", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Work email").fill(e2e.email);
  await page.getByLabel("Password", { exact: true }).fill(e2e.password);
  await page.locator("form").getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/(?:chat|onboarding)/, { timeout: 60_000 });
  if (new URL(page.url()).pathname === "/onboarding") {
    const repositories = page.getByRole("heading", { name: "Choose repositories", exact: true });
    const tickets = page.getByRole("heading", { name: "Link a ticket system", exact: true });
    const team = page.getByRole("heading", { name: "Create a team", exact: true });
    await expect(repositories.or(tickets).or(team)).toBeVisible();
    if (await repositories.isVisible()) {
      await page.getByRole("button", { name: "Skip this step", exact: true }).click();
      await expect(tickets).toBeVisible();
    }
    if (await tickets.isVisible()) {
      await page.getByRole("button", { name: "Skip this step", exact: true }).click();
      await expect(team).toBeVisible();
    }
    await page.getByRole("button", { name: "Continue personal-only" }).click();
  }
  await expect(page).toHaveURL(/\/chat/, { timeout: 60_000 });
}

async function send(page: Page, text: string) {
  const composer = page.getByLabel("Message the agent");
  await expect(composer).toBeEditable();
  await composer.fill(text);
  const stream = page.waitForResponse((response) => /\/chat\/sessions\/[^/]+\/messages\/stream$/.test(response.url()) && response.request().method() === "POST");
  await page.getByRole("button", { name: "Send message" }).click();
  return stream;
}

async function checkAccessibility(page: Page) {
  // Measure settled contrast, not an intermediate entrance-animation opacity.
  await page.waitForFunction(() => document.getAnimations().every(
    (animation) => animation.playState !== "running" || animation.effect?.getComputedTiming().iterations === Infinity,
  ));
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations).toEqual([]);
}

test("sign in, skip onboarding, chat, start a fix run and open it", async ({ page }) => {
  const greeting = `Hello from the e2e suite ${test.info().retry}`;
  await test.step("sign in with email and password", async () => {
    await signIn(page);
  });

  await test.step("open onboarding and skip it", async () => {
    await page.goto("/onboarding");
    await page.getByRole("button", { name: /Skip for now|Finish later/ }).click();
    await expect(page).toHaveURL(/\/chat/, { timeout: 60_000 });
  });

  await test.step("send a message and receive a streamed reply", async () => {
    const response = await send(page, greeting);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/event-stream");
    const body = await response.text();
    expect(body).toContain("event: delta");
    expect(body).toContain("event: done");
    await expect(page.getByText(`Echo: ${greeting}`, { exact: true })).toBeVisible();
    await checkAccessibility(page);
  });

  await test.step("pin the conversation and retain it after a reload", async () => {
    const conversations = page.getByRole("navigation", { name: "Conversations" });
    const conversation = conversations.locator('button[aria-current="true"]').locator("..");
    await conversation.getByRole("button", { name: /^Options for/ }).click();
    await page.getByRole("menuitem", { name: "Pin conversation" }).click();
    await expect(conversation.getByLabel("Pinned")).toBeVisible();
    await page.reload();
    await expect(conversation.getByLabel("Pinned")).toBeVisible();
    await expect(page.getByText(`Echo: ${greeting}`, { exact: true })).toBeVisible();
  });

  let runId = "";
  await test.step("start a fix run from chat", async () => {
    const directive = `[[tool:start_fix ${JSON.stringify({ project_name: e2e.project, ticket_id: "101" })}]]`;
    const response = await send(page, `Please fix ticket 101 ${directive}`);
    expect(response.status()).toBe(200);
    // Skip the screen-reader announcement of the same reply.
    const reply = page.locator("p:not([role=status])").filter({ hasText: /Tool start_fix finished/ });
    await expect(reply).toBeVisible();
    await expect(reply).toContainText(UUID);
    runId = UUID.exec((await reply.textContent()) ?? "")?.[0] ?? "";
    expect(runId, "the start_fix result includes the run id").not.toBe("");
  });

  await test.step("open the run detail page", async () => {
    await page.goto(`/runs/${runId}`);
    await expect(page.getByRole("heading", { level: 1, name: "Greeting shows the wrong name (#101)" })).toBeVisible();
    // Without Docker or a real repository the run may fail later; the page must still show its status.
    await expect(page.getByText(RUN_STATUS).first()).toBeVisible();
    await expect(page.getByText(e2e.project).first()).toBeVisible();
    await page.getByLabel("Filter activity").fill("queued");
    await expect(page.getByText(/ticket 101 queued on/)).toBeVisible();
    await expect(page.getByRole("term").filter({ hasText: /model/i })).toBeVisible();
    await page.getByLabel("Filter activity").fill("no-such-event");
    await expect(page.getByText("No activity matches your filter.")).toBeVisible();
    await checkAccessibility(page);
  });

  await test.step("inspect real workspace tabs and explicit missing-infrastructure states", async () => {
    await page.getByRole("tab", { name: "Terminal", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sandbox output", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Live file changes", exact: true })).toBeVisible();
    const previewResponse = page.waitForResponse((response) => response.url().endsWith(`/runs/${runId}/preview`) && response.request().method() === "GET");
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    expect((await previewResponse).status()).toBe(200);
    await expect(page.getByText(/A published commit is required/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Start isolated preview" })).toBeDisabled();
    await checkAccessibility(page);
    await page.getByRole("tab", { name: "Evidence", exact: true }).click();
    const evidenceResponse = page.waitForResponse((response) => response.url().endsWith(`/runs/${runId}/evidence`) && response.request().method() === "GET");
    await page.getByRole("button", { name: "Load evidence", exact: true }).click();
    expect((await evidenceResponse).status()).toBe(200);
    await expect(page.getByText("No retained artifacts for this commit.")).toBeVisible();
    await checkAccessibility(page);
    await page.getByRole("tab", { name: "Intelligence", exact: true }).click();
    await page.getByLabel("Search query", { exact: true }).fill("profile");
    await page.getByRole("button", { name: "Search repository", exact: true }).click();
    await expect(page.getByRole("tabpanel", { name: "Intelligence" }).getByRole("alert")).toHaveText(
      new RegExp(`^No repository index found for this run and commit, or it has expired \\(Reference: ${UUID.source}\\)$`),
    );
    await checkAccessibility(page);
  });

  await test.step("review requirements and a bounded line-level diff", async () => {
    await expect(page.getByText("Requirements checklist", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Diff", exact: true }).click();
    await page.getByRole("button", { name: "Load diff", exact: true }).click();
    await expect(page.getByText(/No diff snapshot is available yet/)).toBeVisible();
    // The disabled worker creates no code. Inject only the display snapshot; API persistence is covered by pipeline tests.
    await page.route(`${e2e.apiURL}/runs/${runId}/diff`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { available: true, diff: { truncated: true, files: [{
        path: "src/greeting.ts", previous_path: null, binary: false,
        lines: [
          { kind: "hunk", old_line: null, new_line: null, text: "@@ -1 +1 @@" },
          { kind: "removed", old_line: 1, new_line: null, text: 'return "Wrong name";' },
          { kind: "added", old_line: null, new_line: 1, text: 'return "Hello, visitor";' },
        ],
      }] } } });
    });
    await page.getByRole("button", { name: "Refresh diff", exact: true }).click();
    await expect(page.getByText(/This diff is truncated/)).toBeVisible();
    await page.getByText("src/greeting.ts", { exact: true }).click();
    await expect(page.getByRole("table", { name: "Changed lines in src/greeting.ts" })).toContainText('return "Hello, visitor";');
    await checkAccessibility(page);
  });

  await test.step("explicitly retry the run with guidance and retain its original model", async () => {
    const token = await page.evaluate(() => localStorage.getItem("sdlc.access_token"));
    expect(token).not.toBeNull();
    const headers = { authorization: `Bearer ${token}` };
    const sourceResponse = await page.request.get(`${e2e.apiURL}/runs/${runId}`, { headers });
    expect(sourceResponse.status()).toBe(200);
    const source = await sourceResponse.json() as { status: string; model_id: string | null };
    if (["queued", "cloning", "preparing", "fixing", "verifying", "pushing"].includes(source.status)) {
      const cancellation = await page.request.post(`${e2e.apiURL}/runs/${runId}/cancel`, { headers });
      expect([200, 409]).toContain(cancellation.status());
    }
    await page.reload();
    await page.getByRole("button", { name: "Retry with guidance" }).click();
    await expect(page.getByRole("dialog")).toContainText("The original model is retained");
    await checkAccessibility(page);
    await page.getByLabel("Guidance for the agent").fill("Preserve the greeting contract and add a regression test.");
    const retriedResponse = page.waitForResponse((response) =>
      response.url().endsWith(`/runs/${runId}/retry`) && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Start new run", exact: true }).click();
    const response = await retriedResponse;
    expect(response.status()).toBe(202);
    const retried = await response.json() as { run_id: string; source_run_id: string };
    expect(retried.source_run_id).toBe(runId);
    await expect(page).toHaveURL(new RegExp(`/runs/${retried.run_id}$`));
    const detail = await page.request.get(`${e2e.apiURL}/runs/${retried.run_id}`, { headers });
    expect(detail.status()).toBe(200);
    expect((await detail.json() as { model_id: string | null }).model_id).toBe(source.model_id);
    await expect(page.getByRole("heading", { name: "Greeting shows the wrong name (#101)", level: 1 })).toBeVisible();
    const cancellation = await page.request.post(`${e2e.apiURL}/runs/${retried.run_id}/cancel`, { headers });
    expect([200, 409]).toContain(cancellation.status());
  });
});

test("open personal approvals and recovery, then administer a new team", async ({ page }) => {
  await signIn(page);
  await page.goto("/approvals");
  await expect(page.getByRole("heading", { level: 1, name: "Ticket proposals" })).toBeVisible();
  await checkAccessibility(page);
  await page.goto("/recovery");
  await expect(page.getByRole("heading", { level: 1, name: "Worker recovery" })).toBeVisible();
  await page.getByRole("button", { name: "Load job history" }).first().click();
  await expect(page.getByText("Job queued", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop abandoned run" })).toHaveCount(0);
  await checkAccessibility(page);
  await page.goto("/integrations");
  await expect(page.getByRole("heading", { name: "Integrations", exact: true })).toBeVisible();
  await expect(page.getByText(/GitHub App repository access/)).toHaveCount(0);
  await page.goto("/team");
  await page.getByRole("button", { name: "Create team", exact: true }).click();
  const teamSetup = page.getByRole("dialog", { name: "Create a team", exact: true });
  await teamSetup.getByLabel("Team name", { exact: true }).fill(`E2E administrators ${test.info().retry}`);
  await expect(teamSetup.getByLabel("Member 1 email", { exact: true })).toBeVisible();
  await expect(teamSetup.getByLabel("Your role", { exact: true })).toHaveValue("Super admin");
  await teamSetup.getByRole("button", { name: "Create team", exact: true }).click();
  await teamSetup.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).toHaveURL(/\/chat/);
  await page.goto("/integrations");
  await expect(page.getByText(/GitHub App repository access/)).toBeVisible();
  await checkAccessibility(page);
});

test("record release and linked operational evidence through the project lifecycle page", async ({ page }) => {
  const version = `browser-${Date.now()}`;
  const service = `checkout-${version}`;
  const release = page.getByRole("listitem").filter({ hasText: `${version} · staging · succeeded` });
  const observation = page.getByRole("listitem").filter({ hasText: service });
  await signIn(page);
  await page.goto("/projects");
  await page.getByRole("link", { name: "Lifecycle", exact: true }).click();
  await expect(page.getByRole("heading", { name: `${e2e.project} · releases and health` })).toBeVisible();
  await expect(page.getByText(/Manual records do not deploy resources or run health probes/)).toBeVisible();

  await page.getByLabel("Version / release identifier").fill(version);
  await page.getByLabel("Environment", { exact: true }).fill("staging");
  await page.getByRole("button", { name: "Record release evidence" }).click();
  await expect(release).toBeVisible();

  const releaseId = await page.getByLabel("Related release").getByRole("option", { name: new RegExp(version) }).getAttribute("value");
  if (!releaseId) throw new Error("Recorded release is not available for linking health evidence");
  await page.getByLabel("Service / component").fill(service);
  await page.getByLabel("Observed state").selectOption({ label: "Degraded" });
  await page.getByLabel("Related release").selectOption(releaseId);
  await page.getByLabel("Observation summary").fill("Synthetic browser observation; no live health probe was run.");
  await page.getByRole("button", { name: "Record health evidence" }).click();
  await expect(observation).toContainText("degraded");
  await page.reload();
  await expect(release).toBeVisible();
  await expect(observation).toContainText("degraded");
  await expect(page.getByText("Synthetic browser observation; no live health probe was run.")).toBeVisible();
  await checkAccessibility(page);
});

test("open production insights, quality evidence and monitoring proposals", async ({ page }) => {
  await signIn(page);
  await page.goto("/projects");
  await page.getByRole("link", { name: "Insights", exact: true }).click();
  await expect(page.getByRole("heading", { name: `${e2e.project} · production insights` })).toBeVisible();
  await expect(page.getByText("No release bundles yet.")).toBeVisible();
  await page.getByLabel("Window in days").fill("7");
  await page.getByRole("button", { name: "Load delivery analytics" }).click();
  await expect(page.getByText(/7 days · production ·/)).toBeVisible();
  await expect(page.getByText("Not available", { exact: true }).first()).toBeVisible();
  await checkAccessibility(page);
  const [quality] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/quality/policy") && response.request().method() === "GET"),
    page.getByRole("link", { name: "Quality policies", exact: true }).click(),
  ]);
  expect(quality.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/quality/i);
  await checkAccessibility(page);
  await page.goto("/projects");
  const [monitoring] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/monitoring") && response.request().method() === "GET"),
    page.getByRole("link", { name: "Monitoring", exact: true }).click(),
  ]);
  expect(monitoring.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/monitor/i);
  await checkAccessibility(page);
});
