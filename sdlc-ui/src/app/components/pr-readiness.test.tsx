import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { productionApi } from "@/lib/production-api";
import { PrReadiness } from "./pr-readiness";

afterEach(() => vi.restoreAllMocks());
it("explicitly refreshes commit-specific readiness and makes errors retryable", async () => {
  const refresh = vi.spyOn(productionApi, "readiness").mockRejectedValueOnce(new Error("GitHub denied access")).mockResolvedValueOnce({
    run_id: "run", head_sha: "a".repeat(40), checked_at: "2026-12-03T08:00:00Z", status: "unknown", merged: false,
    reasons: ["Branch protection could not be verified."], checks: [], approvals: 0, required_approvals: 1,
    quality: { status: "not_configured", reasons: [] },
  });
  const user = userEvent.setup();
  render(<PrReadiness runId="run" projectId="project" />);
  expect(refresh).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Refresh PR readiness" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("GitHub denied access");
  await user.click(screen.getByRole("button", { name: "Refresh PR readiness" }));
  expect(await screen.findByText("Readiness: unknown")).toBeInTheDocument();
  expect(screen.getByText(`Commit: ${"a".repeat(40)}`)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByText("Branch protection could not be verified.")).toBeInTheDocument();
});
