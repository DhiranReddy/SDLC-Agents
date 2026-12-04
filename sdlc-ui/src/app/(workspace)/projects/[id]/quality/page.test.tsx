import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import QualityPage from "./page";

const mocks = vi.hoisted(() => ({
  role: "super_admin",
  policy: vi.fn(), savePolicy: vi.fn(), reports: vi.fn(), importReport: vi.fn(),
  gate: vi.fn(), exceptions: vi.fn(), createException: vi.fn(), revokeException: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "p1" }) }));
vi.mock("../../../../components/workspace-shell", () => ({
  useWorkspace: () => ({ projects: [{ id: "p1", name: "Example", policy: {} }], user: { role: mocks.role, permissions: { push_branch: mocks.role !== "contributor" } }, workspaceReady: true }),
}));
vi.mock("@/lib/quality-api", () => ({ qualityApi: mocks }));
const defaultPolicy = { enabled: false, required_kinds: [], blocked_severities: [], blocked_licenses: [], minimum_coverage: null };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.role = "super_admin";
  mocks.policy.mockResolvedValue(defaultPolicy);
  mocks.savePolicy.mockImplementation(async (_id, policy) => policy);
  mocks.reports.mockResolvedValue({ items: [] });
  mocks.exceptions.mockResolvedValue({ items: [] });
  mocks.gate.mockResolvedValue({ status: "failed", reasons: ["policy:missing:sarif — Missing sarif report"] });
  mocks.importReport.mockResolvedValue({});
  mocks.createException.mockResolvedValue({});
});

it("saves a confirmed policy, imports JSON, evaluates the gate, and confirms an exception", async () => {
  render(<QualityPage />);
  fireEvent.click(await screen.findByLabelText("Enable quality gates"));
  fireEvent.change(screen.getByLabelText("Blocked licenses (comma-separated)"), { target: { value: "GPL-3.0, AGPL-3.0" } });
  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));
  expect(mocks.savePolicy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(mocks.savePolicy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm policy" }));
  await waitFor(() => expect(mocks.savePolicy).toHaveBeenCalledWith("p1", expect.objectContaining({ enabled: true, blocked_licenses: ["GPL-3.0", "AGPL-3.0"] })));
  const sha = "a".repeat(40);
  fireEvent.change(screen.getByLabelText(/Commit SHA/), { target: { value: sha } });
  fireEvent.click(screen.getByText("Advanced: import evidence"));
  fireEvent.change(screen.getByLabelText("Report kind"), { target: { value: "coverage" } });
  fireEvent.change(screen.getByLabelText("Source"), { target: { value: "CI" } });
  fireEvent.change(screen.getByLabelText("Evidence JSON"), { target: { value: '{"percentage":90}' } });
  fireEvent.click(screen.getByRole("button", { name: "Import report" }));
  await waitFor(() => expect(mocks.importReport).toHaveBeenCalledWith("p1", { commit_sha: sha, kind: "coverage", source: "CI", payload: { percentage: 90 } }));
  fireEvent.click(screen.getByRole("button", { name: "Evaluate gate" }));
  expect(await screen.findByText(/Missing sarif report/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Target key"), { target: { value: "missing:sarif" } });
  fireEvent.change(screen.getByLabelText("Exception reason"), { target: { value: "reviewed" } });
  fireEvent.change(screen.getByLabelText("Exception expiry"), { target: { value: "2030-01-01T10:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Create exception" }));
  expect(mocks.createException).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm exception" }));
  await waitFor(() => expect(mocks.createException).toHaveBeenCalledWith("p1", expect.objectContaining({ commit_sha: sha, target_key: "missing:sarif", reason: "reviewed" })));
});

it("does not offer policy or exception administration to a contributor and shows failures", async () => {
  mocks.role = "contributor";
  mocks.gate.mockRejectedValue(new Error("Gate unavailable"));
  render(<QualityPage />);
  expect(await screen.findByLabelText("Enable quality gates")).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save policy" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create exception" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Import report" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/Commit SHA/), { target: { value: "a".repeat(40) } });
  fireEvent.click(screen.getByRole("button", { name: "Evaluate gate" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Gate unavailable");
});
