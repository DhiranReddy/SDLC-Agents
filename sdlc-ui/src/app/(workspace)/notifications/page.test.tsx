import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import NotificationsPage from "./page";

const calls = vi.hoisted(() => ({ notificationInbox: vi.fn(), markNotificationRead: vi.fn(), markAllNotificationsRead: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: calls }));

beforeEach(() => {
  vi.resetAllMocks();
  calls.notificationInbox.mockResolvedValue({ items: [{
    id: "1", run_id: "run-1", org_id: "team-1", event: "review_changes_requested",
    project: "Payments", ticket_id: "TASK-1", ticket_title: "Add validation",
    created_at: "2026-12-03T12:00:00Z", read_at: null,
  }], unread: 1 });
  calls.markNotificationRead.mockResolvedValue(undefined);
});

it("links a review notification to its team context and records that it was read", async () => {
  render(<NotificationsPage />);
  const link = await screen.findByRole("link", { name: /Changes requested/ });
  expect(link).toHaveAttribute("href", "/runs/run-1?team=team-1");
  link.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(link);
  await waitFor(() => expect(calls.markNotificationRead).toHaveBeenCalledWith("1"));
  expect(screen.queryByText("New", { exact: true })).not.toBeInTheDocument();
});

it("refreshes the selected workspace inbox when the app regains focus", async () => {
  render(<NotificationsPage />);
  await screen.findByRole("link", { name: /Changes requested/ });
  calls.notificationInbox.mockResolvedValue({ items: [], unread: 0 });
  fireEvent.focus(window);
  expect(await screen.findByText("You're all caught up")).toBeInTheDocument();
});
