import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { PushRunCard } from "./push-run-card";

const calls = vi.hoisted(() => ({ run: vi.fn(), runDiff: vi.fn(), pushRun: vi.fn(), raisePullRequest: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: calls }));

const approval = { run_id: "343c003a-3d42-4dbd-9346-67827686acfe", revision: "a".repeat(64), base_branch: "main" };
const diff = { available: true, diff: { truncated: false, files: [{
  path: "index.html", previous_path: null, binary: false,
  lines: [{ kind: "added", old_line: null, new_line: 1, text: "<footer>Privacy Policy</footer>" }],
}] } };
const run = {
  status: "prepared", has_saved_fix: true, review_revision: approval.revision, summary: "Add the privacy footer",
  check_results: [{ name: "secret_scan", status: "passed" }, { name: "build_and_tests", status: "skipped" }],
};

beforeEach(() => {
  vi.resetAllMocks();
  calls.run.mockResolvedValue(run);
  calls.runDiff.mockResolvedValue(diff);
  calls.pushRun.mockResolvedValue({ status: "queued" });
});

async function reviewDiff() {
  fireEvent.click(screen.getByRole("button", { name: "Review and push" }));
  fireEvent.click(await screen.findByRole("button", { name: "Load diff" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Confirm approval and push" })).toBeEnabled());
}

it("reviews saved checks and diff before explicitly approving and queueing the exact revision", async () => {
  const onQueued = vi.fn();
  render(<PushRunCard approval={approval} canPush onQueued={onQueued} />);
  expect(calls.run).not.toHaveBeenCalled();
  expect(calls.pushRun).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Review and push" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveAttribute("data-size", "wide");
  expect(dialog).toHaveClass("grid-rows-[auto_minmax(0,1fr)_auto]", "overflow-hidden");
  expect(dialog.querySelector('[data-slot="alert-dialog-footer"]')).toHaveClass("shrink-0");
  expect(await screen.findByText("build_and_tests: skipped")).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirm approval and push" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Load diff" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Confirm approval and push" })).toBeEnabled());
  expect(calls.pushRun).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Go back" }));
  expect(calls.pushRun).not.toHaveBeenCalled();
  await reviewDiff();
  fireEvent.click(screen.getByRole("button", { name: "Confirm approval and push" }));
  expect(await screen.findByRole("status")).toHaveTextContent("feature-branch push queued");
  expect(calls.pushRun).toHaveBeenCalledExactlyOnceWith(approval.run_id, { approved: true, revision: approval.revision });
  expect(onQueued).toHaveBeenCalledOnce();
  expect(calls.raisePullRequest).not.toHaveBeenCalled();
});

it("blocks a stale revision without recording a review or queueing a push", async () => {
  calls.run.mockResolvedValue({ ...run, review_revision: "b".repeat(64) });
  render(<PushRunCard approval={approval} canPush />);
  fireEvent.click(screen.getByRole("button", { name: "Review and push" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("request a new push card");
  expect(screen.getByRole("button", { name: "Confirm approval and push" })).toBeDisabled();
  expect(calls.pushRun).not.toHaveBeenCalled();
});

it.each(["unavailable", "truncated", "binary"])("does not approve an %s diff", async (kind) => {
  calls.runDiff.mockResolvedValue({
    available: kind !== "unavailable",
    diff: { ...diff.diff, truncated: kind === "truncated", files: [{ ...diff.diff.files[0], binary: kind === "binary" }] },
  });
  render(<PushRunCard approval={approval} canPush />);
  fireEvent.click(screen.getByRole("button", { name: "Review and push" }));
  fireEvent.click(await screen.findByRole("button", { name: "Load diff" }));
  await waitFor(() => expect(calls.runDiff).toHaveBeenCalled());
  expect(screen.getByRole("button", { name: "Confirm approval and push" })).toBeDisabled();
  expect(calls.pushRun).not.toHaveBeenCalled();
});

it("keeps a failed push visible and retries only after another deliberate confirmation", async () => {
  calls.pushRun.mockRejectedValueOnce(new Error("Project push permission changed")).mockResolvedValue({ status: "queued" });
  render(<PushRunCard approval={approval} canPush />);
  await reviewDiff();
  fireEvent.click(screen.getByRole("button", { name: "Confirm approval and push" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Project push permission changed");
  expect(calls.pushRun).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Confirm approval and push" }));
  expect(await screen.findByRole("status")).toHaveTextContent("push queued");
  expect(calls.pushRun).toHaveBeenCalledTimes(2);
});

it("blocks confirmation after role revocation and disables read-only conversations", async () => {
  const view = render(<PushRunCard approval={approval} canPush />);
  await reviewDiff();
  view.rerender(<PushRunCard approval={approval} canPush={false} />);
  expect(screen.getByRole("button", { name: "Confirm approval and push" })).toBeDisabled();
  expect(calls.pushRun).not.toHaveBeenCalled();
  view.unmount();
  render(<PushRunCard approval={approval} canPush disabled />);
  expect(screen.getByRole("button", { name: "Review and push" })).toBeDisabled();
});
