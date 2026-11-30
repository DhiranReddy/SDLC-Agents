/** Settings shared by playwright.config.ts, the global setup and the specs; every value can be overridden from the environment. */
export const e2e = {
  baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3100",
  apiURL: process.env.E2E_API_URL ?? "http://localhost:8100",
  boardsURL: process.env.E2E_BOARDS_URL ?? "http://127.0.0.1:4010",
  email: process.env.E2E_EMAIL ?? "e2e@example.com",
  password: process.env.E2E_PASSWORD ?? "E2e#Pass2026!",
  project: process.env.E2E_PROJECT ?? "E2E Project",
};

export function portOf(url: string): string {
  const parsed = new URL(url);
  return parsed.port || (parsed.protocol === "https:" ? "443" : "80");
}
