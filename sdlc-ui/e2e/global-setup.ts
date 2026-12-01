import { execSync } from "node:child_process";
import path from "node:path";
import { e2e } from "./env";

/** Seeds the e2e user, project and fake ticket integration (sdlc-admin/scripts/e2e-seed.ts) unless E2E_SKIP_SEED=1. */
export default function globalSetup(): void {
  if (process.env.E2E_SKIP_SEED === "1") return;
  execSync("npm run e2e:seed --workspace sdlc-admin", {
    cwd: path.resolve(__dirname, "../.."),
    stdio: "inherit",
    env: {
      ...process.env,
      ...(process.env.E2E_DATABASE_URL ? { DATABASE_URL: process.env.E2E_DATABASE_URL } : {}),
      E2E_BOARDS_URL: e2e.boardsURL,
      E2E_EMAIL: e2e.email,
      E2E_PASSWORD: e2e.password,
      E2E_PROJECT: e2e.project,
    },
  });
}
