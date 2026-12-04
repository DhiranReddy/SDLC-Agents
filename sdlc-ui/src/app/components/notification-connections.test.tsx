import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NotificationConnections } from "./notification-connections";

const calls = vi.hoisted(() => ({
  channels: vi.fn(), status: vi.fn(), create: vi.fn(), start: vi.fn(), pairing: vi.fn(), confirm: vi.fn(),
  cancel: vi.fn(), update: vi.fn(), test: vi.fn(), disconnect: vi.fn(), isAdmin: true,
}));
vi.mock("@/lib/api", () => ({
  api: {
    channels: calls.channels, notificationConnectionStatus: calls.status, createChannel: calls.create,
    startNotificationConnection: calls.start, telegramPairing: calls.pairing, confirmTelegramPairing: calls.confirm,
    cancelTelegramPairing: calls.cancel, updateChannel: calls.update, testChannel: calls.test, deleteChannel: calls.disconnect,
  },
}));
vi.mock("./workspace-shell", () => ({
  useWorkspace: () => ({ user: { permissions: { manage_team: calls.isAdmin } }, projects: [{ id: "p1", name: "Payments" }] }),
}));

const channel = {
  id: "channel-1", kind: "slack", name: "Engineering", project_id: null, events: ["fix_ready"],
  is_enabled: true, connection_method: "slack_oauth", destination: "Workspace / #updates",
  last_tested_at: null, last_error: null,
};

beforeEach(() => {
  vi.spyOn(window, "open").mockReturnValue(null);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.clearAllMocks();
  calls.isAdmin = true;
  calls.channels.mockResolvedValue({ items: [] });
  calls.status.mockResolvedValue({ slack: { available: false, reason: "Configure the Slack app or paste a webhook URL." }, telegram: { available: true, reason: null } });
  calls.create.mockResolvedValue({});
  calls.start.mockResolvedValue({ id: "pair-1", authorize_url: "https://t.me/agent_bot?start=test", expires_at: "2099-01-01T00:00:00Z" });
  calls.pairing.mockResolvedValue({ state: "ready", destination: "@my_chat", expires_at: "2099-01-01T00:00:00Z" });
  calls.confirm.mockResolvedValue({});
  calls.cancel.mockResolvedValue(undefined);
  calls.update.mockResolvedValue({});
  calls.test.mockResolvedValue({ sent: true });
  calls.disconnect.mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("keeps Slack webhook fallback available without OAuth configuration and saves event selection", async () => {
  const user = userEvent.setup();
  render(<NotificationConnections />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect Slack" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Connect Slack" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText(/Configure the Slack app/)).toBeInTheDocument();
  expect(within(dialog).queryByLabelText("Name")).not.toBeInTheDocument();
  expect(within(dialog).getByRole("link", { name: "Open Slack app setup" })).toHaveAttribute("target", "_blank");
  await user.type(within(dialog).getByLabelText("Webhook URL"), "https://hooks.slack.com/services/T/B/secret");
  await user.click(within(dialog).getByText("Notification preferences (optional)"));
  await user.click(within(dialog).getByRole("checkbox", { name: "Fix started" }));
  await user.click(within(dialog).getByRole("button", { name: "Save destination" }));
  await waitFor(() => expect(calls.create).toHaveBeenCalledWith(expect.objectContaining({
    kind: "slack", name: "Slack", target: "https://hooks.slack.com/services/T/B/secret", project_id: null,
    events: expect.not.arrayContaining(["fix_started"]),
  })));
});

it("guides Teams users to Workflows rather than legacy connectors", async () => {
  const user = userEvent.setup();
  render(<NotificationConnections />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect Microsoft Teams" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Connect Microsoft Teams" }));
  expect(screen.getByText(/When a Teams webhook request is received/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Teams setup guide" })).toHaveAttribute("href", expect.stringContaining("learn.microsoft.com"));
  const teams = screen.getByRole("link", { name: "Open Microsoft Teams" });
  expect(teams).toHaveAttribute("href", "https://teams.microsoft.com");
  expect(teams).toHaveAttribute("target", "_blank");
  expect(screen.getByText(/Opening Teams does not connect it yet/)).toBeInTheDocument();
  expect(screen.getByLabelText("Webhook URL")).toHaveAttribute("type", "password");
});

it("connects Resend notification recipients through the configured SMTP account", async () => {
  const user = userEvent.setup();
  render(<NotificationConnections />);
  const addRecipients = await screen.findAllByRole("button", { name: "Add recipients" });
  await user.click(addRecipients[2]);
  await user.type(screen.getByLabelText("Email recipients"), "team@example.com, lead@example.com");
  await user.click(screen.getByRole("button", { name: "Save destination" }));
  await waitFor(() => expect(calls.create).toHaveBeenCalledWith(expect.objectContaining({
    kind: "resend", name: "Resend", target: "team@example.com, lead@example.com",
  })));
});

it("does not enable Telegram notifications until the paired chat is explicitly confirmed", async () => {
  const user = userEvent.setup();
  render(<NotificationConnections />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect Telegram" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Connect Telegram" }));
  expect(await screen.findByText("Confirm @my_chat")).toBeInTheDocument();
  expect(calls.start).toHaveBeenCalledWith("telegram", expect.objectContaining({ name: "Telegram" }));
  expect(window.open).toHaveBeenCalledWith("about:blank", "_blank");
  expect(calls.confirm).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Confirm connection" }));
  await waitFor(() => expect(calls.confirm).toHaveBeenCalledWith("pair-1"));
});

it("cancels the temporary Telegram link when its dialog closes", async () => {
  calls.pairing.mockResolvedValue({ state: "waiting", destination: null, expires_at: "2099-01-01T00:00:00Z" });
  const user = userEvent.setup();
  render(<NotificationConnections />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect Telegram" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Connect Telegram" }));
  expect(await screen.findByRole("link", { name: /Open Telegram/ })).toHaveAttribute("href", "https://t.me/agent_bot?start=test");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(calls.cancel).toHaveBeenCalledWith("pair-1"));
  expect(calls.confirm).not.toHaveBeenCalled();
});

it("manages preferences without exposing credentials, sends tests, and confirms disconnection", async () => {
  calls.channels.mockResolvedValue({ items: [channel] });
  const user = userEvent.setup();
  render(<NotificationConnections />);
  await user.click(await screen.findByRole("button", { name: "Send test" }));
  await waitFor(() => expect(calls.test).toHaveBeenCalledWith("channel-1"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Manage" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Manage" }));
  expect(screen.queryByLabelText("Webhook URL")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Display label (optional)"), { target: { value: "Release updates" } });
  await user.click(screen.getByRole("switch", { name: "Notifications enabled" }));
  await user.click(screen.getByRole("button", { name: "Save preferences" }));
  await waitFor(() => expect(calls.update).toHaveBeenCalledWith("channel-1", {
    name: "Release updates", project_id: null, events: ["fix_ready"], is_enabled: false,
  }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: "Disconnect" }));
  expect(calls.disconnect).not.toHaveBeenCalled();
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(calls.disconnect).toHaveBeenCalledWith("channel-1"));
});

it("starts Slack authorization directly and offers the same link if a new tab is blocked", async () => {
  calls.status.mockResolvedValue({ slack: { available: true, reason: null }, telegram: { available: true, reason: null } });
  calls.start.mockResolvedValue({ id: "slack-1", authorize_url: "https://slack.com/oauth/v2/authorize?state=test", expires_at: "2099-01-01T00:00:00Z" });
  const user = userEvent.setup();
  render(<NotificationConnections />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect Slack" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Connect Slack" }));
  const dialog = await screen.findByRole("dialog");
  expect(calls.start).toHaveBeenCalledExactlyOnceWith("slack", expect.objectContaining({ name: "Slack", project_id: null }));
  expect(window.open).toHaveBeenCalledExactlyOnceWith("about:blank", "_blank");
  expect(within(dialog).getByText(/Your browser did not open a tab/)).toBeInTheDocument();
  expect(within(dialog).getByRole("link", { name: "Open Slack authorization" })).toHaveAttribute("href", "https://slack.com/oauth/v2/authorize?state=test");
  expect(within(dialog).queryByLabelText("Webhook URL")).not.toBeInTheDocument();
  expect(calls.create).not.toHaveBeenCalled();
  calls.channels.mockResolvedValue({ items: [channel] });
  await user.click(within(dialog).getByRole("button", { name: "Refresh connections" }));
  expect(await screen.findByText("Workspace / #updates")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("surfaces failed connection starts instead of claiming authorization or connection succeeded", async () => {
  calls.start.mockRejectedValue(new Error("Bot registration failed"));
  const user = userEvent.setup();
  render(<NotificationConnections />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect Telegram" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Connect Telegram" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Bot registration failed");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(calls.confirm).not.toHaveBeenCalled();
  expect(calls.create).not.toHaveBeenCalled();
});

it("preserves manual Slack setup even when authorization is configured", async () => {
  calls.status.mockResolvedValue({ slack: { available: true, reason: null }, telegram: { available: true, reason: null } });
  const user = userEvent.setup();
  render(<NotificationConnections />);
  await user.click(await screen.findByRole("button", { name: "Use a Slack webhook instead" }));
  expect(screen.getByLabelText("Webhook URL")).toBeInTheDocument();
  expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
  expect(calls.start).not.toHaveBeenCalled();
  expect(window.open).not.toHaveBeenCalled();
});

it("shows failures and leaves non-admin connections read-only", async () => {
  calls.isAdmin = false;
  calls.channels.mockResolvedValue({ items: [{ ...channel, last_error: "Destination needs attention." }] });
  render(<NotificationConnections />);
  expect(await screen.findByText("Needs attention")).toBeInTheDocument();
  expect(screen.getByText("Destination needs attention.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Connect Slack|Manage|Send test|Disconnect/ })).not.toBeInTheDocument();
  expect(calls.status).not.toHaveBeenCalled();
});
