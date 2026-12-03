import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import RecoveryPage from "./page";

const calls = vi.hoisted(() => ({ role: "super_admin", list: vi.fn(), stop: vi.fn(), history: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { recoveryRuns: calls.list, stopAbandonedRun: calls.stop, recoveryHistory: calls.history } }));
vi.mock("../../components/workspace-shell", () => ({
  useWorkspace: () => ({ user: { role: calls.role }, refresh: calls.refresh }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  calls.role = "super_admin";
  calls.list.mockResolvedValue({ items: [{
    id: "run-1", title: "Recover missing account", project_name: "Accounts", status: "fixing",
    error: null, last_error: "Worker stopped", branch: "feature/accounts",
    job_id: 14, job_status: "running", attempts: 2, stale: true, has_live_job: false, can_stop: true,
    last_progress_at: "2026-12-01T00:00:00Z",
  }] });
  calls.stop.mockResolvedValue({ run_id: "run-1", status: "failed" });
  calls.refresh.mockResolvedValue(undefined);
  calls.history.mockResolvedValue({ items: [{ id: 1, job_id: 14, event: "lease_expired", message: "Worker lease expired", created_at: "2026-12-01T00:00:00Z" }] });
});

it("requires confirmation before stopping and shows retained job history without replaying work", async () => {
  render(<RecoveryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Load job history" }));
  expect(await screen.findByText("Worker lease expired")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Stop abandoned run" }));
  expect(calls.stop).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveTextContent("does not rerun work");
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));
  await waitFor(() => expect(calls.stop).toHaveBeenCalledWith("run-1", "fixing"));
});

it("does not load privileged recovery data for contributors", async () => {
  calls.role = "contributor";
  render(<RecoveryPage />);
  expect(screen.getByText(/Only Super admins/)).toBeInTheDocument();
  expect(calls.list).not.toHaveBeenCalled();
});

it("surfaces changed-lease conflicts rather than presenting successful recovery", async () => {
  calls.stop.mockRejectedValue(new Error("A job still owns a live lease"));
  render(<RecoveryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Stop abandoned run" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm stop" }));
  expect(await screen.findByText("A job still owns a live lease")).toBeInTheDocument();
  expect(calls.refresh).not.toHaveBeenCalled();
});
