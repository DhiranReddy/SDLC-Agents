import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { PullRequestCard } from "./pull-request-card";

const approval = { run_id: "343c003a-3d42-4dbd-9346-67827686acfe", branch: "bugfix/BUG-1", base_branch: "main" };
const result = { pr_url: "https://github.com/example/project/pull/42", pr_number: 42, already_raised: false };

afterEach(() => vi.restoreAllMocks());

describe("chat pull request approval", () => {
  it("offers manual review and creates nothing until the second explicit confirmation", async () => {
    const create = vi.spyOn(api, "raisePullRequest").mockResolvedValue(result);
    render(<PullRequestCard approval={approval} canCreate />);
    expect(screen.getByRole("link", { name: "Review manually" })).toHaveAttribute("href", `/runs/${approval.run_id}`);
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Create PR for me" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("bugfix/BUG-1");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("main");
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Create PR for me" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm and raise PR" }));
    await waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith(approval.run_id));
    expect(await screen.findByRole("link", { name: "View pull request" })).toHaveAttribute("href", result.pr_url);
    expect(screen.queryByRole("button", { name: "Create PR for me" })).not.toBeInTheDocument();
  });

  it("keeps publishing failures visible and permits a deliberate retry", async () => {
    const create = vi.spyOn(api, "raisePullRequest")
      .mockRejectedValueOnce(new Error("The published revision requires team approval (Reference: test-ref)"))
      .mockResolvedValue(result);
    render(<PullRequestCard approval={approval} canCreate />);
    fireEvent.click(screen.getByRole("button", { name: "Create PR for me" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm and raise PR" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("requires team approval (Reference: test-ref)");
    expect(screen.queryByRole("link", { name: "View pull request" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and raise PR" }));
    expect(await screen.findByRole("link", { name: "View pull request" })).toBeVisible();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("does not offer automatic creation without Superadmin permission", () => {
    const create = vi.spyOn(api, "raisePullRequest");
    render(<PullRequestCard approval={approval} canCreate={false} />);
    expect(screen.queryByRole("button", { name: "Create PR for me" })).not.toBeInTheDocument();
    expect(screen.getByText("Only a Super admin can create the pull request.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Review manually" })).toBeVisible();
    expect(create).not.toHaveBeenCalled();
  });

  it("blocks confirmation if permission is revoked while the dialog is open", async () => {
    const create = vi.spyOn(api, "raisePullRequest");
    const view = render(<PullRequestCard approval={approval} canCreate />);
    fireEvent.click(screen.getByRole("button", { name: "Create PR for me" }));
    const confirm = await screen.findByRole("button", { name: "Confirm and raise PR" });
    view.rerender(<PullRequestCard approval={approval} canCreate={false} />);
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(create).not.toHaveBeenCalled();
  });

  it("disables creation for read-only conversations", () => {
    const create = vi.spyOn(api, "raisePullRequest");
    render(<PullRequestCard approval={approval} canCreate disabled />);
    expect(screen.getByRole("button", { name: "Create PR for me" })).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
  });
});
