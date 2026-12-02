import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { e2e } from "./env";

// One journey through the product with the fake model provider (AGENT_PROVIDER=fake on the API):
// sign in -> skip onboarding -> chat with a streamed reply -> start a fix run from chat -> open the run.
test.describe.configure({ mode: "serial" });

const RUN_STATUS = /^(Queued|Cloning|Preparing|Fixing|Verifying|Pushing|Needs input|Prepared \(waiting for push\)|Ready to test|Failed|Cancelled|PR raised|Merged|Closed)$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

async function signIn(page: Page) {
  await page.goto("/login");
  await checkAccessibility(page);
  await page.getByRole("tab", { name: "Create account" }).click();
  await checkAccessibility(page);
  await page.getByRole("tab", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Work email").fill(e2e.email);
  await page.getByLabel("Password", { exact: true }).fill(e2e.password);
  await page.locator("form").getByRole("button", { name: /sign in/i }).click();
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
  await test.step("sign in with email and password", async () => {
    await signIn(page);
  });

  await test.step("open onboarding and skip it", async () => {
    await page.goto("/onboarding");
    await page.getByRole("button", { name: /Skip for now|Finish later/ }).click();
    await expect(page).toHaveURL(/\/chat/, { timeout: 60_000 });
  });

  await test.step("send a message and receive a streamed reply", async () => {
    const response = await send(page, "Hello from the e2e suite");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/event-stream");
    const body = await response.text();
    expect(body).toContain("event: delta");
    expect(body).toContain("event: done");
    await expect(page.getByText("Echo: Hello from the e2e suite", { exact: true })).toBeVisible();
    await checkAccessibility(page);
  });

  await test.step("pin the conversation and retain it after a reload", async () => {
    const conversations = page.getByRole("navigation", { name: "Conversations" });
    await conversations.getByRole("button", { name: /^Options for/ }).first().click();
    await page.getByRole("menuitem", { name: "Pin conversation" }).click();
    await expect(conversations.getByLabel("Pinned")).toBeVisible();
    await page.reload();
    await expect(conversations.getByLabel("Pinned")).toBeVisible();
    await expect(page.getByText("Echo: Hello from the e2e suite", { exact: true })).toBeVisible();
  });

  let runId = "";
  await test.step("start a fix run from chat", async () => {
    const directive = `[[tool:start_fix ${JSON.stringify({ project_name: e2e.project, ticket_id: "101" })}]]`;
    const response = await send(page, `Please fix ticket 101 ${directive}`);
    expect(response.status()).toBe(200);
    // Skip the screen-reader announcement of the same reply.
    const reply = page.locator("p:not([role=status])").filter({ hasText: /Tool start_fix finished/ });
    await expect(reply).toBeVisible();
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
