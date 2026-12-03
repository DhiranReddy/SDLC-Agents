import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import ChatPage from "./page";

const calls = vi.hoisted(() => ({
  chatSessions: vi.fn(),
  chatOptions: vi.fn(),
  pinChatSession: vi.fn(),
  chatMessages: vi.fn(),
  streamChat: vi.fn(),
  decidePlan: vi.fn(),
  raisePullRequest: vi.fn(),
  role: "developer",
}));

vi.mock("@/lib/api", () => ({ api: calls }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("../../components/workspace-shell", () => ({
  useWorkspace: () => ({
    user: { name: "Alex", role: calls.role, permissions: { start_fix: true, push_branch: true, onboard_projects: false, raise_pr: calls.role === "super_admin" } },
    projects: [], runs: [], workspaceReady: false, refresh: vi.fn(),
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  calls.role = "developer";
  window.history.replaceState(null, "", "/chat");
  Element.prototype.scrollIntoView = vi.fn();
  calls.chatOptions.mockResolvedValue({ models: [], mcp_servers: [] });
  calls.streamChat.mockResolvedValue(undefined);
});

it.each(["super_admin", "developer", "contributor"])("renders stored PR choices with automatic creation restricted for %s", async (role) => {
  calls.role = role;
  const approval = { run_id: "343c003a-3d42-4dbd-9346-67827686acfe", branch: "bugfix/BUG-1", base_branch: "main" };
  const path = `/runs/${approval.run_id}`;
  const session = { id: "pr-chat", user_id: "me", is_read_only: false, title: "PR review", project_id: null, ticket_id: null, is_pinned: false, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
  calls.chatSessions.mockResolvedValue({ items: [session] });
  calls.chatMessages.mockResolvedValue({ items: [{
    id: 1, role: "assistant", kind: "text", content: `${window.location.origin}${path}`,
    run_id: approval.run_id, data: { pull_request: approval }, created_at: "2026-01-01T00:00:00Z",
  }] });
  calls.raisePullRequest.mockResolvedValue({ pr_url: "https://github.com/example/project/pull/42" });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /^PR review/ }));
  expect(await screen.findByRole("link", { name: "Review manually" })).toHaveAttribute("href", path);
  expect(screen.getByRole("link", { name: "View fix run" })).toHaveAttribute("href", path);
  expect(screen.queryByText(`${window.location.origin}${path}`)).not.toBeInTheDocument();
  expect(calls.raisePullRequest).not.toHaveBeenCalled();
  if (role === "super_admin") {
    fireEvent.click(screen.getByRole("button", { name: "Create PR for me" }));
    expect(await screen.findByRole("alertdialog")).toBeVisible();
    expect(calls.raisePullRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and raise PR" }));
    expect(await screen.findByRole("link", { name: "View pull request" })).toBeVisible();
    expect(calls.raisePullRequest).toHaveBeenCalledExactlyOnceWith(approval.run_id);
  } else {
    expect(screen.queryByRole("button", { name: "Create PR for me" })).not.toBeInTheDocument();
  }
});

it("shows another member's conversation and plan without mutation controls", async () => {
  const other = { id: "other", user_id: "other-user", is_read_only: true, title: "Team conversation", project_id: null, ticket_id: null, is_pinned: false, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
  calls.chatSessions.mockResolvedValue({ items: [other] });
  calls.chatMessages.mockResolvedValue({ items: [
    { id: 1, role: "user", content: "Visible message", attachments: [], created_at: "2026-01-01T00:00:00Z" },
    { id: 2, role: "assistant", kind: "plan", content: "", data: { status: "pending", summary: "Visible plan" }, created_at: "2026-01-01T00:00:00Z" },
  ] });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /Team conversation/ }));
  expect(await screen.findByText("Visible message")).toBeInTheDocument();
  expect(screen.getByText("Visible plan")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Approve & start fix/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Request changes" })).toBeDisabled();
  expect(screen.getByText(/conversation is read-only/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Options for Team conversation" })).not.toBeInTheDocument();
  expect(document.querySelector("textarea")).not.toBeInTheDocument();
  expect(calls.decidePlan).not.toHaveBeenCalled();
});

it("pins a conversation and refreshes the ordered list", async () => {
  const old = { id: "old", title: "Older chat", project_id: null, ticket_id: null, is_pinned: false, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
  const recent = { ...old, id: "new", title: "Newer chat", updated_at: "2026-02-01T00:00:00Z" };
  calls.chatSessions.mockResolvedValueOnce({ items: [recent, old] })
    .mockResolvedValueOnce({ items: [{ ...old, is_pinned: true }, recent] });
  calls.pinChatSession.mockResolvedValue({ ...old, is_pinned: true });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);

  const menu = await screen.findByRole("button", { name: "Options for Older chat" });
  fireEvent.pointerDown(menu, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin conversation" }));
  await waitFor(() => expect(calls.pinChatSession).toHaveBeenCalledWith("old", true));
  await waitFor(() => expect(screen.getByLabelText("Pinned")).toBeInTheDocument());
  const navigation = screen.getByRole("navigation", { name: "Conversations" });
  const titles = within(navigation).getAllByRole("button").filter((button) => /chat/.test(button.textContent ?? ""));
  expect(titles[0]).toHaveTextContent("Older chat");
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
