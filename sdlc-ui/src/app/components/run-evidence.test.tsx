import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { evidenceApi, type ExecutionEvidence } from "@/lib/evidence-api";
import { RunEvidence } from "./run-evidence";

afterEach(() => vi.restoreAllMocks());
it("retries failures and replays recorded events with explicit expiry and truncation", async () => {
  const evidence: ExecutionEvidence = {
    version: 1, run_id: "run", source_sha: "a".repeat(40), status: "failed",
    created_at: "2026-01-01", started_at: null, finished_at: null,
    provenance: { events: "run_events", checks: "checks", diff: "diff", artifacts: "artifacts", retention_days: 90, generated_at: "2026-01-01" },
    expired: true, truncated: true,
    events: [
      { id: "1", step: "start", level: "info", message: "<img src=x onerror=alert(1)>", data: null, data_truncated: false, created_at: "2026-01-01" },
      { id: "2", step: "verify", level: "error", message: "Checks failed", data: null, data_truncated: false, created_at: "2026-01-02" },
    ],
    checks: [], diff: { available: false, truncated: false, files: [], changed_files: [] }, artifacts: [],
  };
  vi.spyOn(evidenceApi, "get").mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce(evidence);
  const user = userEvent.setup();
  const { container } = render(<RunEvidence runId="run" />);
  await user.click(screen.getByRole("button", { name: "Load evidence" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Unavailable");
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText(/Some evidence may have expired/)).toBeInTheDocument();
  expect(screen.getByText(/Evidence was truncated/)).toBeInTheDocument();
  expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
  expect(container.querySelector("img")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("Checks failed")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Previous" }));
  expect(screen.getByText(/Event 1 of 2/)).toBeInTheDocument();
});
