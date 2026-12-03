import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import LoginPage from "./page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));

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
