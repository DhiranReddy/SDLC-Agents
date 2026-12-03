import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { e2e, portOf } from "./e2e/env";

// End-to-end suite: login -> onboarding -> chat (fake model) -> fix run -> run detail. See README "End-to-end tests".
// By default Playwright starts its own API (AGENT_PROVIDER=fake) and UI on ports 8100/3100 plus a fake Azure Boards server;
// already running servers at E2E_API_URL / E2E_BASE_URL are reused outside CI (they must use the fake model provider).
const CI = Boolean(process.env.CI);
const databaseEnv: Record<string, string> = process.env.E2E_DATABASE_URL ? { DATABASE_URL: process.env.E2E_DATABASE_URL } : {};
// Plain `node <script>` commands: npx/.cmd shims fail to spawn here on Windows (EINVAL).
const next = `node "${path.join(path.dirname(require.resolve("next/package.json")), "dist", "bin", "next")}"`;
const uiPort = portOf(e2e.baseURL);
const uiCommand = process.env.E2E_UI_COMMAND ?? `${next} dev -p ${uiPort}`;

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: e2e.baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node e2e/fake-boards.mjs",
      url: `${e2e.boardsURL}/health`,
      env: { E2E_BOARDS_PORT: portOf(e2e.boardsURL) },
      reuseExistingServer: !CI,
      timeout: 30_000,
    },
    {
      command: "node --import tsx src/main.ts",
      cwd: "../sdlc-admin",
      url: `${e2e.apiURL}/health`,
      env: {
        ...databaseEnv,
        AGENT_PROVIDER: "fake",
        WORKER_ENABLED: "false",
        API_PORT: portOf(e2e.apiURL),
        APP_PUBLIC_URL: e2e.apiURL,
        APP_FRONTEND_URL: e2e.baseURL,
        CORS_ORIGINS: e2e.baseURL,
        MAIL_PROVIDER: "log",
        LOG_LEVEL: "warn",
      },
      reuseExistingServer: !CI,
      timeout: 120_000,
      stdout: "pipe",
    },
    {
      command: uiCommand,
      url: `${e2e.baseURL}/login`,
      env: {
        NEXT_PUBLIC_API_URL: e2e.apiURL,
        // A separate build directory so this server can run next to `npm run dev`.
        NEXT_DIST_DIR: process.env.NEXT_DIST_DIR ?? ".next-e2e",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      reuseExistingServer: !CI,
      timeout: 300_000,
    },
  ],
});
