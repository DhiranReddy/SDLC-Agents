import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { intelligenceApi } from "@/lib/intelligence-api";
import { RepoIntelligence } from "./repo-intelligence";

afterEach(() => vi.restoreAllMocks());
it("searches on demand, retries errors and displays commit provenance and advisory limits", async () => {
  const search = vi.spyOn(intelligenceApi, "search").mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce({
    run_id: "run", commit_sha: "a".repeat(40), indexed_at: "2026-12-03T08:00:00Z", query: "widget",
    truncated: true, truncation_reasons: ["Index limit."], excluded_count: 2, results_truncated: true, suggestions_truncated: true,
    matches: [{ path: "src/widget.ts", line: 1, excerpt: "widget" }],
    affected_components: [{ path: "src/widget.ts", reason: "Lexical match" }],
    relevant_tests: [{ path: "tests/widget.test.ts", reason: "Filename resembles a matched component." }],
    advisory: "Lexical suggestions only; verify independently.",
  });
  const user = userEvent.setup();
  const { rerender } = render(<RepoIntelligence runId="run" />);
  expect(search).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText("Search query"), "widget");
  await user.type(screen.getByLabelText(/Commit SHA/), "a".repeat(40));
  await user.click(screen.getByRole("button", { name: "Search repository" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Unavailable");
  await user.click(screen.getByRole("button", { name: "Retry search" }));
  expect(await screen.findByText(`Source commit: ${"a".repeat(40)}`)).toBeInTheDocument();
  expect(search).toHaveBeenLastCalledWith("run", "widget", "a".repeat(40));
  expect(screen.getByText("Index truncated; results may be incomplete.")).toBeInTheDocument();
  expect(screen.getByText("Search results truncated.")).toBeInTheDocument();
  expect(screen.getByText("Test suggestions truncated.")).toBeInTheDocument();
  expect(screen.getByText(/tests\/widget\.test\.ts/)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  rerender(<RepoIntelligence runId="another-run" />);
  expect(screen.queryByText(`Source commit: ${"a".repeat(40)}`)).not.toBeInTheDocument();
  expect(screen.getByLabelText("Search query")).toHaveValue("");
});
