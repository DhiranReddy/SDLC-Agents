import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { PrivateRunPreview } from "./private-run-preview";

const calls = vi.hoisted(() => ({ status: vi.fn(), start: vi.fn(), stop: vi.fn(), link: vi.fn(), verify: vi.fn() }));
vi.mock("@/lib/workspace-api", () => ({ workspaceApi: calls }));
const sha = "a".repeat(40);
beforeEach(() => {
  vi.clearAllMocks();
  calls.status.mockResolvedValue({ enabled: true, reason: null, current: null });
  calls.start.mockResolvedValue({});
});
it("reports unavailable infrastructure without starting or simulating a preview", async () => {
  calls.status.mockResolvedValue({ enabled: false, reason: "Docker is unavailable", current: null });
  render(<PrivateRunPreview runId="run-1" commitSha={sha} canExecute />);
  expect(await screen.findByText(/Docker is unavailable.*not simulated/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start isolated preview" })).toBeDisabled();
  expect(calls.start).not.toHaveBeenCalled();
});
it("requires execution approval and sends the exact published source and bounded lifetime", async () => {
  render(<PrivateRunPreview runId="run-1" commitSha={sha} canExecute />);
  await waitFor(() => expect(calls.status).toHaveBeenCalled());
  expect(screen.getByRole("button", { name: "Start isolated preview" })).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/I approve executing/));
  fireEvent.click(screen.getByRole("button", { name: "Start isolated preview" }));
  await waitFor(() => expect(calls.start).toHaveBeenCalledWith("run-1", {
    approved: true, commit_sha: sha, command: "npm run dev", port: 3000, ttl_minutes: 15,
  }));
});
it("separately confirms browser screenshots and surfaces failed checks", async () => {
  calls.status.mockResolvedValue({ enabled: true, reason: null, current: {
    id: "preview-1", status: "ready", commit_sha: sha, expires_at: "2027-01-01T00:00:00Z", browser_status: null,
  } });
  calls.verify.mockResolvedValue({ passed: false, artifacts: [] });
  render(<PrivateRunPreview runId="run-1" commitSha={sha} canExecute />);
  expect(await screen.findByRole("button", { name: "Run browser verification" })).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/I approve isolated desktop/));
  fireEvent.click(screen.getByRole("button", { name: "Run browser verification" }));
  await waitFor(() => expect(calls.verify).toHaveBeenCalledWith("run-1", "preview-1", "/"));
  expect(await screen.findByText(/Browser checks failed/)).toBeInTheDocument();
});
