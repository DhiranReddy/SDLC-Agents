import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LiveWorkspace } from "./live-workspace";

vi.mock("./run-review", () => ({ RunDiffReview: () => <div>Recorded diff snapshot</div> }));
vi.mock("./private-run-preview", () => ({ PrivateRunPreview: () => <div>Private preview controls</div> }));
vi.mock("./run-evidence", () => ({ RunEvidence: () => <div>Retained execution evidence</div> }));
vi.mock("./repo-intelligence", () => ({ RepoIntelligence: () => <div>Commit-aware search</div> }));

it("switches real legacy-compatible terminal and file evidence without inventing executed commands", () => {
  render(<LiveWorkspace run={{ id: "run-1", status: "failed", commit_sha: null }} canExecute={false} events={[
    { id: 1, run_id: "run-1", step: "sandbox_output", level: "info", message: "Output", created_at: "2026-12-03T10:00:00Z", data: { name: "test", stream: "stderr", output: "Actual test failure" } },
    { id: 2, run_id: "run-1", step: "file_change", level: "info", message: "File updated", created_at: "2026-12-03T10:00:01Z", data: { operation: "updated", path: "src/example.ts" } },
  ]} />);
  expect(screen.getByText(/No published commit yet/)).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Terminal" }), { button: 0, ctrlKey: false });
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
  expect(screen.getByRole("log", { name: "Live sandbox output" })).toHaveTextContent("Actual test failure");
  expect(screen.queryByLabelText("Recorded command outcomes")).not.toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Files" }), { button: 0, ctrlKey: false });
  fireEvent.click(screen.getByRole("tab", { name: "Files" }));
  expect(screen.getByText("src/example.ts")).toBeInTheDocument();
});
