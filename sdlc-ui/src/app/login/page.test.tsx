import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import LoginPage from "./page";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const session = {
  access_token: "test", token_type: "Bearer",
  expires_at: "2099-12-04T10:00:00Z", refresh_expires_at: "2099-12-11T10:00:00Z",
  user: {
    id: "alex", email: "alex@example.com", name: "Alex", picture_url: null, role: "super_admin",
    org: { id: "personal", name: "Personal", domain: null, is_personal: true },
  },
} satisfies Awaited<ReturnType<typeof api.signIn>>;

beforeEach(() => {
  router.replace.mockClear();
  window.history.replaceState(null, "", "/login");
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("reports an unavailable auth API instead of claiming providers are unconfigured", async () => {
  vi.spyOn(api, "providers").mockRejectedValue(new Error("Not Found"));
  render(<TooltipProvider><LoginPage /></TooltipProvider>);

  expect(await screen.findByText(/could not reach the api to load sign-in options/i)).toBeInTheDocument();
  expect(screen.queryByText("Not configured")).not.toBeInTheDocument();
});

it("retries loading auth providers", async () => {
  const providers = vi.spyOn(api, "providers")
    .mockRejectedValueOnce(new Error("Not Found"))
    .mockResolvedValueOnce({ github: false, google: false, password: true, dev_login: false });
  const user = userEvent.setup();
  render(<TooltipProvider><LoginPage /></TooltipProvider>);

  const retry = await screen.findByRole("button", { name: "Retry" });
  await user.click(retry);
  await waitFor(() => expect(providers).toHaveBeenCalledTimes(2));
  expect(await screen.findAllByText("Not configured")).toHaveLength(2);
});

it("opens chat on returning sign-in without consulting unfinished onboarding", async () => {
  vi.spyOn(api, "providers").mockResolvedValue({ github: false, google: false, password: true, dev_login: false });
  vi.spyOn(api, "signIn").mockResolvedValue(session);
  const onboarding = vi.spyOn(api, "onboarding").mockRejectedValue(new Error("Setup is unavailable"));
  const user = userEvent.setup();
  render(<TooltipProvider><LoginPage /></TooltipProvider>);
  await user.type(await screen.findByLabelText("Work email"), "alex@example.com");
  await user.type(screen.getByLabelText("Password", { exact: true }), "Password123!");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/chat"));
  expect(onboarding).not.toHaveBeenCalled();
});

it("still starts onboarding after email sign-up", async () => {
  vi.spyOn(api, "providers").mockResolvedValue({ github: false, google: false, password: true, dev_login: false });
  vi.spyOn(api, "signUp").mockResolvedValue(session);
  const user = userEvent.setup();
  render(<TooltipProvider><LoginPage /></TooltipProvider>);
  await user.click(screen.getByRole("tab", { name: "Create account" }));
  await user.type(screen.getByLabelText("Full name"), "Alex");
  await user.type(screen.getByLabelText("Work email"), "alex@example.com");
  await user.type(screen.getByLabelText("Password", { exact: true }), "Password123!");
  await user.click(screen.getByRole("button", { name: "Create account" }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/onboarding"));
});
