import { expect, test, type Page } from "@playwright/test";
import { e2e } from "./env";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(e2e.email);
  await page.getByLabel("Password", { exact: true }).fill(e2e.password);
  await page.locator("form").getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/(?:chat|onboarding)/, { timeout: 60_000 });
  if (new URL(page.url()).pathname === "/onboarding") await page.goto("/chat");
  await expect(page).toHaveURL(/\/chat/, { timeout: 60_000 });
}

// Regression: a state update on every keystroke used to pile up as nested sync updates until React threw
// "Maximum update depth exceeded" (#185) roughly every 50 keystrokes, dropping that character.
test("fast typing in the chat composer keeps every character and raises no errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signIn(page);
  const composer = page.getByLabel("Message the agent");
  await expect(composer).toBeEditable();
  const text = "Health check: reply in one short sentence saying which tools you have available.";
  for (let round = 0; round < 3; round++) {
    await composer.fill("");
    await composer.pressSequentially(text, { delay: 0 });
    await expect(composer).toHaveValue(text);
  }
  expect(errors).toEqual([]);
});
