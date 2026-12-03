import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import ApprovalsPage from "./page";

const calls = vi.hoisted(() => ({
  list: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: {
    ticketAutomationProposals: calls.list,
    approveTicketAutomationProposal: calls.approve,
    rejectTicketAutomationProposal: calls.reject,
  },
}));
vi.mock("../../components/workspace-shell", () => ({
  useWorkspace: () => ({ user: { permissions: { start_fix: true } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: calls.push }) }));

const proposal = {
  id: "proposal-1",
  org_id: "org-1",
  project_id: "project-1",
  project_name: "Payments",
  integration_id: "integration-1",
  provider: "azure_boards" as const,
  external_id: "4821",
  trigger_label: "agent-fix",
  content_hash: "abcdef1234567890",
  ticket_snapshot: {
    provider: "azure_boards" as const,
    ticket_id: "4821",
    url: null,
    title: "Fix upload validation",
    type: "Bug",
    status: "New",
    priority: null,
    severity: null,
    assignee: null,
    reporter: null,
    labels: ["agent-fix"],
    created_at: null,
    updated_at: null,
    description: "Reject unsupported file types.",
    acceptance_criteria: null,
    steps_to_reproduce: null,
    comments: [],
    attachments: [],
    related: [],
    raw: {},
  },
  source_delivery_id: "delivery-1",
  status: "pending" as const,
  run_id: null,
  approved_by_id: null,
  rejected_by_id: null,
  created_at: "2026-01-01T00:00:00Z",
  reviewed_at: null,
  approved_by_email: null,
  rejected_by_email: null,
  start_roles: ["super_admin"],
};

beforeEach(() => {
  vi.clearAllMocks();
  calls.list.mockResolvedValue({ items: [proposal] });
  calls.approve.mockResolvedValue({ proposal_id: proposal.id, run_id: "run-1", status: "started" });
  calls.reject.mockResolvedValue({ proposal_id: proposal.id, status: "rejected" });
});

it("never approves implicitly and requires the explicit confirmation action", async () => {
  const user = userEvent.setup();
  render(<ApprovalsPage />);

  expect(await screen.findByText("Fix upload validation")).toBeInTheDocument();
  expect(calls.approve).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Approve and start fix" }));
  expect(screen.getByRole("heading", { name: "Start a fix for Fix upload validation?" })).toBeInTheDocument();
  expect(calls.approve).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Confirm approval and start fix" }));
  await waitFor(() => expect(calls.approve).toHaveBeenCalledExactlyOnceWith(proposal.id));
  await waitFor(() => expect(calls.push).toHaveBeenCalledWith("/runs/run-1"));
});

it("makes stale-ticket conflicts explicit and does not navigate to a run", async () => {
  const user = userEvent.setup();
  calls.approve.mockRejectedValue(new Error("The ticket changed after review; a new proposal requires review."));
  render(<ApprovalsPage />);

  await user.click(await screen.findByRole("button", { name: "Approve and start fix" }));
  await user.click(screen.getByRole("button", { name: "Confirm approval and start fix" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("The ticket changed after review");
  expect(calls.push).not.toHaveBeenCalled();
});
