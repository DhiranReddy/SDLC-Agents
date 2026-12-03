import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import TicketAutomationSettings from "./ticket-automation-settings";

const calls = vi.hoisted(() => ({ config: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: {
    ticketAutomationConfig: calls.config,
    updateTicketAutomationConfig: calls.save,
  },
}));
vi.mock("./workspace-shell", () => ({
  useWorkspace: () => ({ user: { permissions: { manage_team: true } } }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  calls.config.mockResolvedValue({
    config: { enabled: false, trigger_label: "agent-fix" },
    ticket_provider: "jira",
  });
  calls.save.mockResolvedValue({
    config: { enabled: true, trigger_label: "agent-fix" },
    ticket_provider: "jira",
  });
});

it("saves the enabled trigger and label through the project settings API", async () => {
  const user = userEvent.setup();
  render(<TicketAutomationSettings projectId="project-1" projectName="Payments" />);

  const enabled = await screen.findByRole("checkbox", { name: /enable ticket-triggered proposals/i });
  await user.click(enabled);
  await user.click(screen.getByRole("button", { name: "Save automation" }));

  await waitFor(() => expect(calls.save).toHaveBeenCalledWith("project-1", {
    enabled: true,
    trigger_label: "agent-fix",
  }));
});

it("keeps settings visible and reports save failures", async () => {
  const user = userEvent.setup();
  calls.save.mockRejectedValue(new Error("Project settings are read-only"));
  render(<TicketAutomationSettings projectId="project-1" projectName="Payments" />);

  await screen.findByRole("checkbox", { name: /enable ticket-triggered proposals/i });
  await user.click(screen.getByRole("button", { name: "Save automation" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Project settings are read-only");
  expect(screen.getByLabelText("Trigger label")).toHaveValue("agent-fix");
});
