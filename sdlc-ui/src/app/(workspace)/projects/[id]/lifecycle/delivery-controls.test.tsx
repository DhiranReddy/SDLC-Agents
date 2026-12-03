import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import DeliveryControls from "./delivery-controls";

const calls = vi.hoisted(() => ({
  deliveryConfig: vi.fn(),
  deliveryActions: vi.fn(),
  saveDeliveryConfig: vi.fn(),
  requestDelivery: vi.fn(),
  approveDelivery: vi.fn(),
  refreshDelivery: vi.fn(),
  cancelDelivery: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: calls }));
const pending = {
  id: "action-1",
  project_id: "project-1",
  operation: "deploy",
  environment: "staging",
  version: "v1",
  commit_sha: "1".repeat(40),
  workflow_id: "24",
  workflow_ref: "main",
  workflow_sha: "2".repeat(40),
  status: "pending",
  provider_run_id: null,
  provider_url: null,
  conclusion: null,
  error: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  calls.deliveryConfig.mockResolvedValue({ config: { workflow: "delivery.yml", environments: ["staging"] }, revision: 1 });
  calls.deliveryActions.mockResolvedValue({ items: [pending] });
  calls.approveDelivery.mockResolvedValue({ ...pending, status: "queued" });
  calls.refreshDelivery.mockResolvedValue({ ...pending, status: "completed", conclusion: "success" });
  calls.requestDelivery.mockResolvedValue({ ...pending, operation: "rollback" });
});

it("requires confirmation to dispatch and refreshes the existing request without dispatching again", async () => {
  render(<DeliveryControls projectId="project-1" canWrite isAdmin />);
  fireEvent.click(await screen.findByRole("button", { name: "Review and approve workflow" }));
  expect(calls.approveDelivery).not.toHaveBeenCalled();
  expect(screen.getByText(/incur charges/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Approve and dispatch" }));
  await waitFor(() => expect(calls.approveDelivery).toHaveBeenCalledWith("project-1", "action-1"));
  fireEvent.click(await screen.findByRole("button", { name: "Refresh workflow status" }));
  await waitFor(() => expect(calls.refreshDelivery).toHaveBeenCalledWith("project-1", "action-1"));
  expect(await screen.findByText("completed · success")).toBeInTheDocument();
  expect(calls.approveDelivery).toHaveBeenCalledTimes(1);
});

it("lets developers request rollback approval but does not expose admin dispatch or configuration controls", async () => {
  calls.deliveryActions.mockResolvedValue({ items: [] });
  render(<DeliveryControls projectId="project-1" canWrite isAdmin={false} />);
  fireEvent.change(await screen.findByLabelText("Delivery operation"), { target: { value: "rollback" } });
  fireEvent.change(screen.getByLabelText("Delivery version"), { target: { value: "v1" } });
  fireEvent.change(screen.getByLabelText("Target commit SHA"), { target: { value: "1".repeat(40) } });
  fireEvent.click(screen.getByRole("button", { name: "Request delivery approval" }));
  await waitFor(() =>
    expect(calls.requestDelivery).toHaveBeenCalledWith("project-1", {
      operation: "rollback",
      environment: "staging",
      version: "v1",
      commit_sha: "1".repeat(40),
    }),
  );
  expect(calls.approveDelivery).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Review and approve workflow" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save workflow configuration" })).not.toBeInTheDocument();
});
