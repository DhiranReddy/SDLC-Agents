import { expect, test } from "@playwright/test";
import type { ChatProgress, CurrentUser, Project } from "../src/lib/api";

const user: CurrentUser = {
  id: "ui-user", name: "Alex", email: "alex@example.test", picture_url: null, account_role: "admin_user",
  role: "super_admin", role_label: "Admin user",
  permissions: { create_team: true, manage_team: true, onboard_projects: true, start_fix: true, push_branch: true, raise_pr: true, close_pr: true, view_activity: true },
  org: { id: "personal", name: "Personal", is_personal: true, domain: null },
  teams: [
    { id: "personal", name: "Personal", role: "super_admin", is_personal: true, is_current: true, member_count: 1, project_count: 1, created_at: "" },
    { id: "payments", name: "Payments", role: "developer", is_personal: false, is_current: false, member_count: 3, project_count: 2, created_at: "" },
  ],
  sign_in_methods: ["password"], connections: [],
  session: { id: "ui-session", access_ttl_minutes: 15, refresh_idle_days: 7, refresh_max_days: 30 },
};
const project: Project = {
  id: "project-1", name: "Customer account management service",
  description: "A longer repository description to exercise readable card details and wrapping actions.",
  repository: { provider: "github", url: "https://github.com/example/accounts", owner: "example", name: "accounts", branches: [], azure_project: null },
  default_branch: "feature/long-branch-name-for-responsive-layout-check",
  run_config: { stack: "TypeScript / Node.js", build: "npm run build", lint: "npm run lint", test: "npm test" },
  ticket_system: null, created_at: "2026-12-04T00:00:00Z", policy: {}, repo_memory: "",
};

test("returning sign-in avoids onboarding and quick actions and workspace switching stay usable", async ({ page, baseURL }) => {
  const onboardingRequests: string[] = [];
  const session = {
    access_token: "synthetic-ui-test", token_type: "Bearer",
    expires_at: "2099-12-04T00:00:00Z", refresh_expires_at: "2099-12-11T00:00:00Z", user,
  };
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.resourceType() !== "fetch") return route.continue();
    const url = new URL(request.url());
    if (url.origin === new URL(baseURL!).origin) return route.continue();
    const pathname = url.pathname;
    const responses: Record<string, unknown> = {
      "/auth/providers": { github: true, google: true, password: true, dev_login: false },
      "/auth/login": session,
      "/auth/refresh": session,
      "/auth/me": user,
      "/list-onboarded-projects": { items: [project] },
      "/runs": { items: [] },
      "/chat/sessions": { items: [] },
      "/chat/options": { models: [], mcp_servers: [], external_mcp_url: "" },
    };
    if (pathname === "/auth/onboarding") {
      onboardingRequests.push(pathname);
      return route.fulfill({ status: 503, json: { detail: "Setup unavailable" } });
    }
    if (pathname in responses) return route.fulfill({ json: responses[pathname] });
    return route.fulfill({ status: 503, json: { detail: `Unexpected test API request: ${pathname}` } });
  });

  await page.goto("/login");
  await page.getByLabel("Work email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill("Password123!");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole("region", { name: "Getting started" })).toHaveCount(0);
  await page.getByRole("button", { name: "/fix Start a fix" }).click();
  await expect(page.getByLabel("Message the agent")).toHaveValue("/fix ");
  await page.getByRole("button", { name: /^Switch workspace: Personal/ }).click();
  const switcher = page.getByRole("dialog", { name: "Workspace switcher" });
  await expect(switcher.getByText("Payments", { exact: true })).toBeVisible();
  await expect(switcher.getByRole("button", { name: "New workspace" })).toBeVisible();
  await expect(switcher.getByRole("button", { name: "Projects", exact: true })).toHaveCount(0);
  await expect(switcher.getByRole("button", { name: "Onboard projects" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto("/projects");
  const navigation = page.getByRole("navigation", { name: `${project.name} pages` });
  await expect(navigation).toBeVisible();
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ["Lifecycle", "Insights", "Quality", "Monitoring", "Settings"]) {
      await expect(navigation.getByRole("link", { name, exact: true })).toBeVisible();
    }
    const dimensions = await navigation.evaluate((element) => {
      const card = element.closest('[data-slot="card"]')!;
      const bounds = card.getBoundingClientRect();
      return {
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
        linksWithinCard: [...element.querySelectorAll("a")].every((link) => {
          const rect = link.getBoundingClientRect();
          return rect.left >= bounds.left && rect.right <= bounds.right;
        }),
      };
    });
    expect(dimensions, `Project layout at ${width}px`).toEqual({ pageOverflow: false, linksWithinCard: true });
    if (width === 1440 || width === 390) {
      const path = test.info().outputPath(`projects-${width}.png`);
      await page.screenshot({ path });
      await test.info().attach(`Projects at ${width}px`, { path, contentType: "image/png" });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/auth/callback?redirect_to=%2Fchat");
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole("button", { name: "/fix Start a fix" })).toBeVisible();
  expect(onboardingRequests).toEqual([]);
});

test("saved code arrives through SSE and updates the compact panel without a reload", async ({ page, baseURL }) => {
  const session = { id: "live-edits", title: "Implement account change", project_id: null, is_pinned: false, created_at: "2026-12-04T06:00:00Z", updated_at: "2026-12-04T06:00:00Z" };
  await page.addInitScript(() => {
    localStorage.setItem("sdlc.access_token", "synthetic-edit-test");
    const fetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (String(input).includes("/chat/sessions/live-edits/stream?")) {
        return new Response(new ReadableStream({
          start(controller) {
            const listener = (event: Event) => {
              if (event instanceof CustomEvent) {
                controller.enqueue(new TextEncoder().encode(`event: progress\ndata: ${JSON.stringify(event.detail)}\n\n`));
              }
            };
            window.addEventListener("sdlc-test-progress", listener);
            init?.signal?.addEventListener("abort", () => {
              window.removeEventListener("sdlc-test-progress", listener);
              controller.close();
            }, { once: true });
            document.documentElement.dataset.editStreamReady = "true";
          },
        }), { headers: { "Content-Type": "text/event-stream" } });
      }
      return fetch(input, init);
    };
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.resourceType() !== "fetch" || url.origin === new URL(baseURL!).origin) return route.continue();
    const responses: Record<string, unknown> = {
      "/auth/me": user,
      "/list-onboarded-projects": { items: [project] },
      "/runs": { items: [] },
      "/chat/sessions": { items: [session] },
      "/chat/sessions/live-edits/messages": { items: [] },
      "/chat/options": { models: [], mcp_servers: [], external_mcp_url: "" },
    };
    if (url.pathname in responses) return route.fulfill({ json: responses[url.pathname] });
    return route.fulfill({ status: 503, json: { detail: `Unexpected test API request: ${url.pathname}` } });
  });
  await page.goto("/chat?c=live-edits");
  await expect(page.locator("html")).toHaveAttribute("data-edit-stream-ready", "true");
  const progress = (id: number, path: string, text: string): ChatProgress => ({
    id, run_id: "run-edits", step: "file_change", level: "info", message: `updated ${path}`, created_at: session.created_at,
    data: { path, operation: "updated", diff: { truncated: false, files: [{
      path, previous_path: null, binary: false, lines: [
        { kind: "removed", old_line: 18, new_line: null, text: "return previousValue;" },
        { kind: "added", old_line: null, new_line: 18, text },
      ],
    }] } },
  });
  const send = async (event: ChatProgress) => page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("sdlc-test-progress", { detail }));
  }, event);
  await send(progress(1, "src/account.ts", "return correctedValue;"));
  const panel = page.getByRole("region", { name: "Live code changes" });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("return correctedValue;");
  await send(progress(2, "src/account.ts", "return validatedValue;"));
  await expect(panel).toContainText("return validatedValue;");
  await expect(panel).not.toContainText("return correctedValue;");
  await send(progress(3, "src/account.test.ts", "expect(value).toBe(true);"));
  await expect(panel.getByRole("table", { name: "Changed lines in src/account.test.ts" })).toBeVisible();
  await panel.getByLabel("Edited file").selectOption("run-edits:src/account.ts");
  await expect(panel).toContainText("return validatedValue;");
  await page.setViewportSize({ width: 390, height: 900 });
  const fits = await panel.evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth);
  expect(fits).toBe(true);
  await expect(page).toHaveURL(/\/chat\?c=live-edits$/);
});
