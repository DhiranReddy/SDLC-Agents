import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import RunDetailPage from "./page";

const calls = vi.hoisted(() => ({
  run: vi.fn(),
  events: vi.fn(),
  startRun: vi.fn(),
  retryRun: vi.fn(),
  streamRunEvents: vi.fn(),
  raisePullRequest: vi.fn(),
  pullRequestFeedback: vi.fn(),
  followUpRun: vi.fn(),
  syncRunTicket: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  role: "developer",
  isPersonal: true,
  teamReview: vi.fn(),
  decideReview: vi.fn(),
  switchTeam: vi.fn(),
  openTeam: vi.fn(),
  teamIds: ["selected-team"],
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "original-run" }),
  useRouter: () => ({ push: calls.push }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/lib/team-review-api", () => ({
  teamReviewApi: { get: calls.teamReview, decide: calls.decideReview },
}));
vi.mock("@/lib/team-api", () => ({ teamApi: { switchTeam: calls.switchTeam } }));
vi.mock("@/lib/api", () => ({
  api: {
    run: calls.run,
    startRun: calls.startRun,
    retryRun: calls.retryRun,
    streamRunEvents: calls.streamRunEvents,
    raisePullRequest: calls.raisePullRequest,
    pullRequestFeedback: calls.pullRequestFeedback,
    followUpRun: calls.followUpRun,
    syncRunTicket: calls.syncRunTicket,
  },
  allRunEvents: calls.events,
}));
const permissionsFor = (role: string) => ({
  manage_team: role === "super_admin",
  onboard_projects: role === "super_admin",
  start_fix: true,
  push_branch: role !== "contributor",
  raise_pr: role === "super_admin",
  close_pr: role === "super_admin",
  view_activity: role === "super_admin",
});
vi.mock("../../../components/workspace-shell", () => ({
  openCurrentTeam: calls.openTeam,
  useWorkspace: () => ({ user: { role: calls.role, teams: calls.teamIds.map((id) => ({ id })), org: { id: "selected-team", is_personal: calls.isPersonal }, permissions: permissionsFor(calls.role) }, refresh: calls.refresh }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/runs/original-run");
  calls.role = "developer";
  calls.isPersonal = true;
  calls.teamIds = ["selected-team"];
  calls.switchTeam.mockResolvedValue({ team_id: "other-team" });
  calls.run.mockResolvedValue({
    id: "original-run",
    project_id: "project-1",
    project_name: "Project",
    status: "failed",
    ticket: { id: "42", title: "Test ticket", url: null, status: null, acceptance_criteria: null },
    instructions: "Original guidance",
    branch: null,
    base_branch: "main",
    changed_files: [],
    check_results: [],
    usage: { input_tokens: 0, output_tokens: 0 },
    attempts: 1,
  });
  calls.events.mockResolvedValue([]);
  calls.refresh.mockResolvedValue(undefined);
  calls.startRun.mockResolvedValue({ run_id: "new-run" });
  calls.retryRun.mockResolvedValue({ run_id: "new-run" });
  calls.streamRunEvents.mockImplementation(() => new Promise(() => {}));
  calls.raisePullRequest.mockResolvedValue({ pr_url: "https://example.test/pr/1" });
  calls.pullRequestFeedback.mockResolvedValue({ items: [] });
  calls.followUpRun.mockResolvedValue({ run_id: "follow-up-run", review_feedback_count: 1 });
  calls.syncRunTicket.mockResolvedValue({ provider: "jira", ticket_id: "42" });
});

it("starts the confirmed retry for the same project and ticket and navigates to it", async () => {
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Retry with guidance" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Guidance for the agent" }), { target: { value: "Original guidance plus tests" } });
  fireEvent.click(screen.getByRole("button", { name: "Start new run" }));
  await waitFor(() =>
    expect(calls.retryRun).toHaveBeenCalledWith("original-run", "Original guidance plus tests"),
  );
  expect(calls.startRun).not.toHaveBeenCalled();
  expect(calls.push).toHaveBeenCalledWith("/runs/new-run");
});

it("offers an explicit answer-and-retry flow for runs awaiting clarification", async () => {
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, status: "needs_input", summary: "Should inactive users retain access?" });
  render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Answer and retry" }));
  expect(screen.getAllByText(/Should inactive users retain access/).length).toBeGreaterThan(0);
  expect(calls.retryRun).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox", { name: "Guidance for the agent" }), { target: { value: "Inactive users must lose access. Keep the existing API." } });
  fireEvent.click(screen.getByRole("button", { name: "Start new run" }));
  await waitFor(() => expect(calls.retryRun).toHaveBeenCalledWith("original-run", "Inactive users must lose access. Keep the existing API."));
});

it("shows the persisted worker model when present", async () => {
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, model_id: "oc:review-model" });
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );
  expect(await screen.findByText("oc:review-model")).toBeInTheDocument();
  expect(screen.getByText("Model")).toBeInTheDocument();
});

it("reloads the full timeline when polling observes a terminal status before SSE completion", async () => {
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, status: "fixing" });
  vi.useFakeTimers();
  try {
    await act(async () => {
      render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
    });
    expect(calls.events).toHaveBeenCalledTimes(1);
    calls.run.mockResolvedValue({ ...run, status: "failed" });
    calls.events.mockResolvedValue([{ id: 9, step: "failed", level: "error", message: "Final verification failed", created_at: "2026-12-03T00:00:00Z" }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(calls.events).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Final verification failed")).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it("offers retry to a Contributor too, since every role can start fixes", async () => {
  calls.role = "contributor";
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );
  expect(await screen.findByRole("button", { name: "Retry with guidance" })).toBeInTheDocument();
});

it("only lets a Super admin raise a pull request", async () => {
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, status: "ready_for_test", branch: "feature/42" });
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );
  expect(await screen.findByRole("button", { name: "Raise pull request" })).toBeDisabled();
});

it("asks a Super admin for confirmation before creating a pull request", async () => {
  calls.role = "super_admin";
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, status: "ready_for_test", branch: "ai-fix/42" });
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Raise pull request" }));
  expect(calls.raisePullRequest).not.toHaveBeenCalled();
  expect(screen.getByText(/create a pull request from ai-fix\/42 into main/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and raise PR" }));
  await waitFor(() => expect(calls.raisePullRequest).toHaveBeenCalledWith("original-run"));
});

it("blocks a shared-team PR until the published revision has been approved", async () => {
  calls.role = "super_admin";
  calls.isPersonal = false;
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, status: "ready_for_test", branch: "feature/42", commit_sha: "published-sha" });
  const pending = { revision: "published-sha", can_review: true, decision: null, items: [] };
  calls.teamReview.mockResolvedValue(pending);
  calls.decideReview.mockResolvedValue({
    ...pending,
    decision: { revision: "published-sha", decision: "approved", comment: null, reviewer_user_id: "admin", created_at: "2026-12-03T12:00:00Z" },
  });
  render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
  const publish = await screen.findByRole("button", { name: "Raise pull request" });
  expect(publish).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: "Approve changes" }));
  await waitFor(() => expect(publish).toBeEnabled());
  expect(calls.raisePullRequest).not.toHaveBeenCalled();
  expect(calls.decideReview).toHaveBeenCalledWith("original-run", "published-sha", "approved", "");
});

it("rejects a notification link to a team the account cannot access before fetching a run", async () => {
  window.history.replaceState(null, "", "/runs/original-run?team=removed-team");
  render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
  expect(await screen.findByText(/no longer have access to the team/)).toBeInTheDocument();
  expect(calls.run).not.toHaveBeenCalled();
  expect(calls.switchTeam).not.toHaveBeenCalled();
});

it("switches to an accessible notification team before opening the run", async () => {
  calls.teamIds = ["selected-team", "other-team"];
  window.history.replaceState(null, "", "/runs/original-run?team=other-team");
  render(<TooltipProvider><RunDetailPage /></TooltipProvider>);
  await waitFor(() => expect(calls.openTeam).toHaveBeenCalledWith("/runs/original-run"));
  expect(calls.switchTeam).toHaveBeenCalledWith("other-team");
  expect(calls.run).not.toHaveBeenCalled();
});

it.each([false, true])("loads review feedback and confirms follow-up with existing-PR mode %s", async (updateExisting) => {
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, status: "pr_raised", pr_number: 14, pr_url: "https://example.test/pr/14" });
  calls.pullRequestFeedback.mockResolvedValue({
    items: [
      {
        kind: "comment",
        author: "reviewer",
        body: "Please add a regression test",
        path: "src/app.ts",
        line: 12,
        created_at: "2026-01-01T00:00:00Z",
        url: null,
      },
    ],
  });
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Load feedback" }));
  expect(await screen.findByText("Please add a regression test")).toBeInTheDocument();
  if (updateExisting) fireEvent.click(screen.getByRole("checkbox", { name: "Update existing PR branch after verification" }));
  fireEvent.click(screen.getByRole("button", { name: "Start follow-up fix" }));
  expect(calls.followUpRun).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and start fix" }));
  await waitFor(() => updateExisting
    ? expect(calls.followUpRun).toHaveBeenCalledWith("original-run", true)
    : expect(calls.followUpRun).toHaveBeenCalledWith("original-run"));
  expect(calls.push).toHaveBeenCalledWith("/runs/follow-up-run");
});

it("requires confirmation before posting a ticket update", async () => {
  const run = await calls.run();
  calls.run.mockResolvedValue({ ...run, ticket: { ...run.ticket, source: "ticket" } });
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );
  fireEvent.change(await screen.findByRole("textbox", { name: "Ticket comment" }), { target: { value: "Fix is ready" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Ticket status transition" }), { target: { value: "Done" } });
  fireEvent.click(screen.getByRole("button", { name: "Review and sync ticket" }));
  expect(calls.syncRunTicket).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm external update" }));
  await waitFor(() => expect(calls.syncRunTicket).toHaveBeenCalledWith("original-run", { comment: "Fix is ready", status: "Done" }));
});

it("filters run activity by message, step or level", async () => {
  calls.events.mockResolvedValue([
    { id: 1, step: "cloning", level: "info", message: "Repository cloned", created_at: "2026-01-01T00:00:00Z" },
    { id: 2, step: "verifying", level: "error", message: "Tests failed", created_at: "2026-01-01T00:01:00Z" },
  ]);
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );
  const filter = await screen.findByRole("textbox", { name: "Filter activity" });
  fireEvent.change(filter, { target: { value: "ERROR" } });
  expect(screen.getByText("Tests failed")).toBeInTheDocument();
  expect(screen.queryByText("Repository cloned")).not.toBeInTheDocument();
  fireEvent.change(filter, { target: { value: "unknown" } });
  expect(screen.getByText("No activity matches your filter.")).toBeInTheDocument();
});

it("shows streamed sandbox output and the latest operation for each changed file", async () => {
  calls.events.mockResolvedValue([
    {
      id: 1,
      run_id: "original-run",
      step: "sandbox_output",
      level: "info",
      message: "test output",
      data: { name: "test", stream: "stdout", output: "PASS: tests green\n" },
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: 2,
      run_id: "original-run",
      step: "file_change",
      level: "info",
      message: "created src/login.ts",
      data: { operation: "created", path: "src/login.ts" },
      created_at: "2026-01-01T00:00:01Z",
    },
    {
      id: 3,
      run_id: "original-run",
      step: "file_change",
      level: "info",
      message: "updated src/login.ts",
      data: { operation: "updated", path: "src/login.ts" },
      created_at: "2026-01-01T00:00:02Z",
    },
  ]);
  render(
    <TooltipProvider>
      <RunDetailPage />
    </TooltipProvider>,
  );

  const terminal = await screen.findByRole("tab", { name: "Terminal" });
  fireEvent.mouseDown(terminal, { button: 0, ctrlKey: false });
  fireEvent.click(terminal);
  expect(await screen.findByRole("log", { name: "Live sandbox output" })).toHaveTextContent("PASS: tests green");
  const files = screen.getByRole("tab", { name: "Files" });
  fireEvent.mouseDown(files, { button: 0, ctrlKey: false });
  fireEvent.click(files);
  const filesPanel = screen.getByRole("tabpanel", { name: "Files" });
  expect(within(filesPanel).getByText("src/login.ts")).toBeInTheDocument();
  expect(within(filesPanel).getByText("updated")).toBeInTheDocument();
});
