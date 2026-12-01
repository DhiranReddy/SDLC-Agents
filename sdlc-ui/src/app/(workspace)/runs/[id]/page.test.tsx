import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import RunDetailPage from "./page";

const calls = vi.hoisted(() => ({
  run: vi.fn(),
  events: vi.fn(),
  startRun: vi.fn(),
  raisePullRequest: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  role: "developer",
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "original-run" }),
  useRouter: () => ({ push: calls.push }),
}));
vi.mock("@/lib/api", () => ({ api: { run: calls.run, startRun: calls.startRun, raisePullRequest: calls.raisePullRequest }, allRunEvents: calls.events }));
vi.mock("../../../components/workspace-shell", () => ({
  useWorkspace: () => ({ user: { role: calls.role }, refresh: calls.refresh }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  calls.role = "developer";
  calls.run.mockResolvedValue({
    id: "original-run", project_id: "project-1", project_name: "Project", status: "failed",
    ticket: { id: "42", title: "Test ticket", url: null, status: null, acceptance_criteria: null },
    instructions: "Original guidance", branch: null, base_branch: "main", changed_files: [],
    check_results: [], usage: { input_tokens: 0, output_tokens: 0 }, attempts: 1,
  });
  calls.events.mockResolvedValue([]);
  calls.refresh.mockResolvedValue(undefined);
  calls.startRun.mockResolvedValue({ run_id: "new-run" });
  calls.raisePullRequest.mockResolvedValue({ pr_url: "https://example.test/pr/1" });
});

it("starts the confirmed retry for the same project and ticket and navigates to it", async () => {
  render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Retry with guidance" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Guidance for the agent" }), { target: { value: "Original guidance plus tests" } });
  fireEvent.click(screen.getByRole("button", { name: "Start new run" }));
  await waitFor(() => expect(calls.startRun).toHaveBeenCalledWith({
    project_id: "project-1", ticket_id: "42", instructions: "Original guidance plus tests",
  }));
  expect(calls.push).toHaveBeenCalledWith("/runs/new-run");
});

it("does not offer retry to a viewer", async () => {
  calls.role = "viewer";
  render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
  await screen.findByRole("heading", { name: "Test ticket" });
  expect(screen.queryByRole("button", { name: "Retry with guidance" })).not.toBeInTheDocument();
});

it("asks for confirmation before creating a pull request", async () => {
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, status: "ready_for_test", branch: "ai-fix/42" });
  render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Raise pull request" }));
  expect(calls.raisePullRequest).not.toHaveBeenCalled();
  expect(screen.getByText(/create a pull request from ai-fix\/42 into main/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and raise PR" }));
  await waitFor(() => expect(calls.raisePullRequest).toHaveBeenCalledWith("original-run"));
});

it("filters run activity by message, step or level", async () => {
  calls.events.mockResolvedValue([
    { id: 1, step: "cloning", level: "info", message: "Repository cloned", created_at: "2026-01-01T00:00:00Z" },
    { id: 2, step: "verifying", level: "error", message: "Tests failed", created_at: "2026-01-01T00:01:00Z" },
  ]);
  render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
  const filter = await screen.findByRole("textbox", { name: "Filter activity" });
  fireEvent.change(filter, { target: { value: "ERROR" } });
  expect(screen.getByText("Tests failed")).toBeInTheDocument();
  expect(screen.queryByText("Repository cloned")).not.toBeInTheDocument();
  fireEvent.change(filter, { target: { value: "unknown" } });
  expect(screen.getByText("No activity matches your filter.")).toBeInTheDocument();
});
