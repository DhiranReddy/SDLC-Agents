import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { WorkspaceReadiness } from "./workspace-readiness";

const calls = vi.hoisted(() => ({ readiness: vi.fn(), channels: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { workspaceReadiness: calls.readiness, channels: calls.channels } }));
vi.mock("./workspace-shell", () => ({ useWorkspace: () => ({ workspaceReady: true, projects: [{ id: "p1" }] }) }));
const readiness = {
  checked_at: "2026-12-03T10:00:00Z",
  sandbox: { state: "unavailable", detail: "Docker is not reachable on the API host." },
  model: { state: "configured", detail: "Credentials configured; access not verified." },
};
beforeEach(() => {
  vi.resetAllMocks();
  calls.readiness.mockResolvedValue(readiness);
  calls.channels.mockResolvedValue({ items: [] });
});

it("distinguishes configuration and recorded tests from verified execution", async () => {
  calls.channels.mockResolvedValue({ items: [{ is_enabled: true, last_tested_at: "2026-12-03T09:00:00Z", last_error: "Delivery failed" }] });
  render(<WorkspaceReadiness />);
  expect(await screen.findByText("Configured, not verified")).toBeInTheDocument();
  expect(screen.getByText("Needs setup")).toBeInTheDocument();
  expect(screen.getByText("Needs attention")).toBeInTheDocument();
  expect(screen.getByText(/1 enabled destination; 0 with a successful test/)).toBeInTheDocument();
  expect(screen.getByText(/worker-host execution and end-to-end delivery still need your staging dry run/)).toBeInTheDocument();
});

it("shows loading, surfaces failures and replaces stale success only after a retry", async () => {
  calls.readiness.mockRejectedValueOnce(new Error("Checks unavailable"));
  render(<WorkspaceReadiness />);
  expect(screen.getByRole("status", { name: "Checking workspace readiness" })).toBeInTheDocument();
  expect(await screen.findByRole("alert")).toHaveTextContent("Checks unavailable");
  expect(screen.queryByText("Configured, not verified")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Refresh checks" }));
  expect(await screen.findByText("Configured, not verified")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
