import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import RunsPage from "./page";

vi.mock("../../components/workspace-shell", () => ({
  useWorkspace: () => ({
    user: { id: "reviewer" },
    runs: [
      { id: "prepared", status: "prepared", review_status: null, project_name: "Payments", branch: null, base_branch: "main", created_at: "2026-12-03T12:00:00Z", ticket: { id: "TASK-1", title: "Prepared change", source: "ticket" } },
      { id: "revise", status: "ready_for_test", review_status: "changes_requested", project_name: "Payments", branch: "feature/revise", base_branch: "main", created_at: "2026-12-03T12:00:00Z", ticket: { id: "TASK-2", title: "Needs revision", source: "ticket" } },
      { id: "done", status: "pr_raised", review_status: null, project_name: "Payments", branch: "feature/done", base_branch: "main", created_at: "2026-12-03T12:00:00Z", ticket: { id: "TASK-3", title: "Completed review", source: "ticket" } },
    ],
  }),
}));

beforeEach(() => window.history.replaceState(null, "", "/runs?status=review"));

it("opens the team review queue from navigation and filters changes requested", async () => {
  render(<TooltipProvider><RunsPage /></TooltipProvider>);
  expect(await screen.findByRole("link", { name: /Prepared change/ })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Needs revision/ })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Completed review/ })).not.toBeInTheDocument();
  const changes = screen.getByRole("tab", { name: /Changes requested/ });
  fireEvent.mouseDown(changes, { button: 0, ctrlKey: false });
  fireEvent.click(changes);
  expect(screen.getByRole("link", { name: /Needs revision/ })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Prepared change/ })).not.toBeInTheDocument();
});
