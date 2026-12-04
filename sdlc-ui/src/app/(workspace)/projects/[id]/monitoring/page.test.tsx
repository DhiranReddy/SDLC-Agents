import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import MonitoringPage from "./page";

const calls = vi.hoisted(() => ({
  config: vi.fn(), proposals: vi.fn(), setConfig: vi.fn(), rotate: vi.fn(), approve: vi.fn(), reject: vi.fn(),
}));
const workspace = vi.hoisted(() => ({ projects: [{ id: "p1", name: "Example" }], workspaceReady: true,
  user: { permissions: { manage_team: true, start_fix: true } } }));
vi.mock("@/lib/monitoring-api", () => ({ monitoringApi: calls }));
vi.mock("@/lib/api", () => ({ API_URL: "https://api.example.test" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "p1" }) }));
vi.mock("../../../../components/workspace-shell", () => ({
  useWorkspace: () => workspace,
}));

beforeEach(() => {
  vi.clearAllMocks();
  calls.config.mockResolvedValue({ enabled: true, configured: true });
  calls.proposals.mockResolvedValue({ items: [{
    id: "proposal", status: "pending", alert: { source: "generic", service: "api", environment: "prod",
      observedAt: "2025-01-01T00:00:00Z", severity: "high", summary: "Latency" },
    release_id: "r1", release_version: "v1", correlation: "candidate", run_id: null,
  }] });
  calls.approve.mockResolvedValue({});
  calls.rotate.mockResolvedValue({ secret: "new-secret" });
});

it("shows candidate evidence and never approves without explicit confirmation", async () => {
  render(<MonitoringPage />);
  expect(await screen.findByText(/candidate, not confirmed/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Approve fix" }));
  expect(calls.approve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve fix" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm fix approval" }));
  await waitFor(() => expect(calls.approve).toHaveBeenCalledWith("p1", "proposal"));
});

it("confirms rotation and shows the returned secret once", async () => {
  render(<MonitoringPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Generate / rotate secret" }));
  expect(calls.rotate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm secret rotation" }));
  expect(await screen.findByText("new-secret")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText("new-secret")).not.toBeInTheDocument();
});

it("confirms rejection and displays approval failures", async () => {
  calls.approve.mockRejectedValueOnce(new Error("Project policy denies this role"));
  calls.reject.mockResolvedValue({});
  render(<MonitoringPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  expect(calls.reject).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve fix" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm fix approval" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Project policy denies this role");
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm rejection" }));
  await waitFor(() => expect(calls.reject).toHaveBeenCalledWith("p1", "proposal"));
});
