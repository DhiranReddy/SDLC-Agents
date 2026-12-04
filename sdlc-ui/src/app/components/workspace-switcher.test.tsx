import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/lib/api";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceSwitcher } from "./workspace-switcher";

const user: CurrentUser = {
  id: "user", name: "Alex", email: "alex@example.test", picture_url: null, account_role: "admin_user",
  role: "super_admin", role_label: "Super admin",
  permissions: { create_team: true, manage_team: true, onboard_projects: true, start_fix: true, push_branch: true, raise_pr: true, close_pr: true, view_activity: true },
  org: { id: "current", name: "Engineering", domain: null, is_personal: false },
  teams: [
    { id: "current", name: "Engineering", role: "super_admin", is_current: true, is_personal: false, member_count: 2, project_count: 4, created_at: "" },
    { id: "personal", name: "Private workspace", role: "super_admin", is_current: false, is_personal: true, member_count: 1, project_count: 1, created_at: "" },
  ],
  sign_in_methods: ["password"], connections: [], email_verified: true,
  session: { id: "session", access_ttl_minutes: 15, refresh_idle_days: 7, refresh_max_days: 30 },
};
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

it("searches workspaces and switches only after keyboard selection", async () => {
  const onSwitch = vi.fn().mockResolvedValue(undefined);
  const keyboard = userEvent.setup();
  render(<TooltipProvider><SidebarProvider><WorkspaceSwitcher user={user} switching="" onSwitch={onSwitch} onCreate={vi.fn()} /></SidebarProvider></TooltipProvider>);
  await keyboard.click(screen.getByRole("button", { name: "Switch workspace, current: Engineering" }));
  const dialog = screen.getByRole("dialog", { name: "Workspace switcher" });
  expect(within(dialog).getByRole("option", { name: /Engineering/ })).toHaveAttribute("aria-disabled", "true");
  expect(within(dialog).getByText("Current workspace")).toBeInTheDocument();
  await keyboard.type(screen.getByRole("combobox", { name: "Find a workspace" }), "PRIVATE");
  expect(within(dialog).queryByRole("option", { name: /Engineering/ })).not.toBeInTheDocument();
  expect(within(dialog).getByRole("option", { name: /Private workspace/ })).toBeInTheDocument();
  expect(onSwitch).not.toHaveBeenCalled();
  await keyboard.keyboard("{ArrowDown}{Enter}");
  expect(onSwitch).toHaveBeenCalledExactlyOnceWith("personal", "Private workspace");
});

it("keeps management and new-workspace actions available when search has no matches", async () => {
  const onCreate = vi.fn();
  const keyboard = userEvent.setup();
  render(<TooltipProvider><SidebarProvider><WorkspaceSwitcher user={user} switching="" onSwitch={vi.fn()} onCreate={onCreate} /></SidebarProvider></TooltipProvider>);
  await keyboard.click(screen.getByRole("button", { name: /Switch workspace, current/ }));
  await keyboard.type(screen.getByRole("combobox", { name: "Find a workspace" }), "unknown");
  expect(screen.getByText("No workspaces match your search.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Workspaces & invitations" })).toHaveAttribute("href", "/team#your-teams");
  await keyboard.click(screen.getByRole("button", { name: "New workspace" }));
  expect(onCreate).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
