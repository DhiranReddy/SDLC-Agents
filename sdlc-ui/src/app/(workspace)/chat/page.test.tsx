import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import ChatPage from "./page";

const calls = vi.hoisted(() => ({
  chatSessions: vi.fn(),
  chatOptions: vi.fn(),
}));

vi.mock("@/lib/api", () => ({ api: calls }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("../../components/workspace-shell", () => ({
  useWorkspace: () => ({
    user: { name: "Alex", role: "developer", permissions: { start_fix: true, push_branch: true, onboard_projects: false } },
    projects: [], runs: [], workspaceReady: false, refresh: vi.fn(),
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/chat");
  Element.prototype.scrollIntoView = vi.fn();
  calls.chatOptions.mockResolvedValue({ models: [], mcp_servers: [] });
});

it("shows conversation loading failures and retries without showing an empty state", async () => {
  calls.chatSessions.mockRejectedValueOnce(new Error("Connection unavailable"))
    .mockResolvedValueOnce({ items: [] });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);

  expect(await screen.findByRole("alert")).toHaveTextContent("Connection unavailable");
  expect(screen.queryByText("Your conversations will appear here.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByText("Your conversations will appear here.")).toBeInTheDocument());
  expect(calls.chatSessions).toHaveBeenCalledTimes(2);
});

it("ignores an older request failure after a newer search succeeds", async () => {
  let rejectOld: (error: Error) => void = () => undefined;
  calls.chatSessions.mockReturnValueOnce(new Promise((_, reject) => { rejectOld = reject; }))
    .mockResolvedValueOnce({ items: [] });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);

  await waitFor(() => expect(calls.chatSessions).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByLabelText("Search conversations"), { target: { value: "new" } });
  await waitFor(() => expect(screen.getByText("No conversations match “new”.")).toBeInTheDocument());
  await act(async () => rejectOld(new Error("Old request failed")));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
