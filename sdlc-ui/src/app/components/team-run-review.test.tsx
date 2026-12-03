import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { TeamReviewState } from "@/lib/team-review-api";
import { TeamRunReview } from "./team-run-review";

const calls = vi.hoisted(() => ({ get: vi.fn(), decide: vi.fn() }));
vi.mock("@/lib/team-review-api", () => ({ teamReviewApi: calls }));

const pending: TeamReviewState = { revision: "saved-revision-1", can_review: true, decision: null, items: [] };
const approved: TeamReviewState = {
  ...pending,
  decision: { revision: "saved-revision-1", decision: "approved", comment: null, reviewer_user_id: "reviewer", created_at: "2026-12-03T12:00:00Z" },
};

beforeEach(() => {
  vi.resetAllMocks();
  calls.get.mockResolvedValue(pending);
  calls.decide.mockResolvedValue(approved);
});

it("approves only the loaded revision and reports the server result without publishing", async () => {
  const onChange = vi.fn();
  render(<TeamRunReview runId="run-1" awaitingPush onChange={onChange} />);
  fireEvent.click(await screen.findByRole("button", { name: "Approve changes" }));
  await waitFor(() => expect(calls.decide).toHaveBeenCalledWith("run-1", "saved-revision-1", "approved", ""));
  expect(onChange).toHaveBeenLastCalledWith(approved);
  expect(screen.getByText("Approved", { exact: true })).toBeInTheDocument();
});

it("requires an explanation when requesting changes", async () => {
  render(<TeamRunReview runId="run-1" awaitingPush onChange={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Request changes" }));
  expect(screen.getByText(/Explain what needs to change/)).toBeInTheDocument();
  expect(calls.decide).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox", { name: "Review comment" }), { target: { value: "Add regression tests." } });
  fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
  await waitFor(() => expect(calls.decide).toHaveBeenCalledWith("run-1", "saved-revision-1", "changes_requested", "Add regression tests."));
});

it("does not grant approval when the revision changed on the server", async () => {
  calls.decide.mockRejectedValue(new Error("Revision changed. Refresh and review again."));
  const onChange = vi.fn();
  render(<TeamRunReview runId="run-1" awaitingPush={false} onChange={onChange} />);
  fireEvent.click(await screen.findByRole("button", { name: "Approve changes" }));
  expect(await screen.findByText("Revision changed. Refresh and review again.")).toBeInTheDocument();
  expect(onChange).toHaveBeenLastCalledWith(null);
  expect(screen.queryByText("Approved", { exact: true })).not.toBeInTheDocument();
});

it("shows the review without decision controls to an ineligible member", async () => {
  calls.get.mockResolvedValue({ ...pending, can_review: false });
  render(<TeamRunReview runId="run-1" awaitingPush onChange={vi.fn()} />);
  expect(await screen.findByText("Awaiting review")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Approve changes" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Request changes" })).not.toBeInTheDocument();
});
