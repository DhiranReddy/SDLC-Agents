import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RequirementsReview, RunDiffReview } from "./run-review";

const calls = vi.hoisted(() => ({ diff: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { runDiff: calls.diff } }));

it("loads an explicitly requested diff with line numbers, safe text and truncation warning", async () => {
  calls.diff.mockResolvedValue({
    available: true, diff: { truncated: true, files: [{ path: "index.html", previous_path: null, binary: false,
      lines: [{ kind: "added", old_line: null, new_line: 4, text: "<script>unsafe()</script>" }] }] },
  });
  const { container } = render(<RunDiffReview runId="run-1" />);
  expect(calls.diff).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Load diff" }));
  await waitFor(() => expect(calls.diff).toHaveBeenCalledWith("run-1"));
  expect(await screen.findByText(/This diff is truncated/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("index.html"));
  expect(screen.getByText("<script>unsafe()</script>")).toBeInTheDocument();
  expect(screen.getByText("4")).toBeInTheDocument();
  expect(container.querySelector("script")).toBeNull();
});

it("shows missing requirements and labels evidence as advisory rather than claiming verification", () => {
  render(<RequirementsReview run={{ requirements_evidence: { truncated: false, items: [
    { criterion: "Handle missing accounts", status: "unaddressed", explanation: null, implementation_paths: [], test_paths: [], test_check: "not_run" },
    { criterion: "Preserve API", status: "claimed", explanation: "Agent explanation", implementation_paths: [], test_paths: [], test_check: "passed" },
  ] } }} />);
  expect(screen.getByText("Unaddressed")).toBeInTheDocument();
  expect(screen.getByText("Agent claim only")).toBeInTheDocument();
  expect(screen.getByText(/not independent proof/)).toBeInTheDocument();
});

it("surfaces diff retrieval errors and permits an explicit retry", async () => {
  calls.diff.mockRejectedValueOnce(new Error("Run not found"));
  render(<RunDiffReview runId="run-2" />);
  fireEvent.click(screen.getByRole("button", { name: "Load diff" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Run not found");
  expect(screen.getByRole("button", { name: "Load diff" })).toBeEnabled();
});

it("uses the parent dialog scroll area instead of nested per-file scrolling", async () => {
  calls.diff.mockResolvedValue({
    available: true, diff: { truncated: false, files: [{ path: "large.ts", previous_path: null, binary: false,
      lines: [{ kind: "added", old_line: null, new_line: 1, text: "new line" }] }] },
  });
  render(<RunDiffReview runId="run-3" dialog />);
  fireEvent.click(screen.getByRole("button", { name: "Load diff" }));
  fireEvent.click(await screen.findByText("large.ts"));
  expect(screen.getByRole("region", { name: "Diff for large.ts" })).toHaveClass("max-h-none", "overflow-visible");
});
