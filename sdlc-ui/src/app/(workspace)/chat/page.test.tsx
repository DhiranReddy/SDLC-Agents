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
  run: vi.fn(),
  runDiff: vi.fn(),
  pushRun: vi.fn(),
  refresh: vi.fn(),
  role: "developer",
}));

vi.mock("@/lib/api", () => ({ api: calls }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("../../components/workspace-shell", () => ({
  useWorkspace: () => ({
    user: { name: "Alex", role: calls.role, permissions: { start_fix: true, push_branch: true, onboard_projects: false, raise_pr: calls.role === "super_admin" } },
    projects: [], runs: [], workspaceReady: true, refresh: calls.refresh,
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  calls.role = "developer";
  window.history.replaceState(null, "", "/chat");
  Element.prototype.scrollIntoView = vi.fn();
  calls.chatOptions.mockResolvedValue({ models: [], mcp_servers: [] });
  calls.streamChat.mockResolvedValue(undefined);
  calls.refresh.mockResolvedValue(undefined);
});

it("uses complete quick-action labels and fills /fix without sending a request", async () => {
  calls.chatSessions.mockResolvedValue({ items: [] });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);
  const fix = await screen.findByRole("button", { name: "/fix Start a fix" });
  expect(screen.queryByRole("region", { name: "Getting started" })).not.toBeInTheDocument();
  expect(fix).not.toHaveTextContent(",");
  fireEvent.click(fix);
  expect(screen.getByLabelText("Message the agent")).toHaveValue("/fix ");
  expect(calls.streamChat).not.toHaveBeenCalled();
});

it("shows saved code edits from chat progress even after command output displaces the activity messages", async () => {
  const session = { id: "editing", title: "Live edit", project_id: null, is_pinned: false, created_at: "2026-12-04T00:00:00Z", updated_at: "2026-12-04T00:00:00Z" };
  calls.chatSessions.mockResolvedValue({ items: [session] });
  calls.chatMessages.mockResolvedValue({ items: [] });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /^Live edit/ }));
  await waitFor(() => expect(calls.streamChat).toHaveBeenCalled());
  const handlers = calls.streamChat.mock.calls.at(-1)![3];
  await act(async () => {
    handlers.onProgress({
      id: 1, run_id: "run", step: "file_change", level: "info", message: "updated account.ts", created_at: session.created_at,
      data: { path: "account.ts", operation: "updated", diff: { truncated: false, files: [{
        path: "account.ts", previous_path: null, binary: false,
        lines: [{ kind: "added", old_line: null, new_line: 7, text: "return correctedValue;" }],
      }] } },
    });
    for (let id = 2; id < 40; id++) handlers.onProgress({
      id, run_id: "run", step: "sandbox_output", level: "info", message: "Checking", created_at: session.created_at,
    });
  });
  expect(screen.getByRole("region", { name: "Live code changes" })).toHaveTextContent("return correctedValue;");
  expect(screen.queryByText("updated account.ts")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "New" }));
  expect(screen.queryByRole("region", { name: "Live code changes" })).not.toBeInTheDocument();
});

it.each(["super_admin", "developer", "contributor"])("wires stored push approval and explicit confirmation for %s", async (role) => {
  calls.role = role;
  const approval = { run_id: "343c003a-3d42-4dbd-9346-67827686acfe", revision: "a".repeat(64), base_branch: "main" };
  const session = { id: "push-chat", user_id: "me", is_read_only: false, title: "Push saved fix", project_id: null, ticket_id: null, is_pinned: false, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
  calls.chatSessions.mockResolvedValue({ items: [session] });
  calls.chatMessages.mockResolvedValue({ items: [{
    id: 1, role: "assistant", content: "Review and confirm this saved revision.",
    run_id: approval.run_id, data: { push_approval: approval }, created_at: session.created_at,
  }] });
  calls.run.mockResolvedValue({ status: "prepared", has_saved_fix: true, review_revision: approval.revision, check_results: [], summary: "Saved fix" });
  calls.runDiff.mockResolvedValue({ available: true, diff: { truncated: false, files: [{ path: "file.txt", previous_path: null, binary: false, lines: [] }] } });
  calls.pushRun.mockResolvedValue({ status: "queued" });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /^Push saved fix/ }));
  expect(await screen.findByRole("link", { name: "View fix run" })).toHaveAttribute("href", `/runs/${approval.run_id}`);
  expect(calls.pushRun).not.toHaveBeenCalled();
  if (role === "contributor") {
    expect(screen.queryByRole("button", { name: "Review and push" })).not.toBeInTheDocument();
  } else {
    fireEvent.click(screen.getByRole("button", { name: "Review and push" }));
    fireEvent.click(await screen.findByRole("button", { name: "Load diff" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm approval and push" })).toBeEnabled());
    expect(calls.pushRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm approval and push" }));
    expect(await screen.findByText(/Approval recorded and feature-branch push queued/)).toBeVisible();
    expect(calls.pushRun).toHaveBeenCalledExactlyOnceWith(approval.run_id, { approved: true, revision: approval.revision });
  }
  expect(calls.raisePullRequest).not.toHaveBeenCalled();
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

it("shows automatic completion choices and confirms the published revision without a separate run-page approval", async () => {
  calls.role = "super_admin";
  const approval = {
    run_id: "343c003a-3d42-4dbd-9346-67827686acfe", branch: "feature/SCRUM-42", base_branch: "main",
    revision: "a".repeat(64), manual_url: "https://github.com/example/project/compare/main...feature%2FSCRUM-42?expand=1",
  };
  const session = { id: "completed-chat", user_id: "me", is_read_only: false, title: "Completed fix", project_id: null, ticket_id: null, is_pinned: false, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
  calls.chatSessions.mockResolvedValue({ items: [session] });
  calls.chatMessages.mockResolvedValue({ items: [{
    id: 1, role: "assistant", content: "Feature branch code pushed. Ready for PR review.",
    run_id: approval.run_id, data: { pull_request: approval }, created_at: session.created_at,
  }] });
  calls.run.mockResolvedValue({
    status: "ready_for_test", review_revision: approval.revision, branch: approval.branch, base_branch: approval.base_branch,
    summary: "Completed feature", check_results: [{ name: "test", status: "passed" }],
  });
  calls.runDiff.mockResolvedValue({ available: true, diff: { truncated: false, files: [{ path: "file.txt", previous_path: null, binary: false, lines: [] }] } });
  calls.raisePullRequest.mockResolvedValue({ pr_url: "https://github.com/example/project/pull/42" });
  render(<TooltipProvider><ChatPage /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /^Completed fix/ }));
  const manual = await screen.findByRole("link", { name: "Create PR" });
  expect(manual).toHaveAttribute("href", approval.manual_url);
  expect(manual).toHaveAttribute("target", "_blank");
  expect(calls.raisePullRequest).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Create PR for me" }));
  expect(await screen.findByText("test: passed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirm and raise PR" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Load diff" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Confirm and raise PR" })).toBeEnabled());
  expect(calls.raisePullRequest).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and raise PR" }));
  expect(await screen.findByRole("link", { name: "View pull request" })).toBeVisible();
  expect(calls.raisePullRequest).toHaveBeenCalledExactlyOnceWith(approval.run_id, { approved: true, revision: approval.revision, branch: approval.branch });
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
