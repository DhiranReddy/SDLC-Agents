import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/lib/api";
import { teamApi, type IncomingInvite } from "@/lib/team-api";
import { TeamMemberships } from "./team-memberships";
import { openCurrentTeam, useWorkspace } from "./workspace-shell";

vi.mock("@/lib/team-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/team-api")>();
  return { ...actual, teamApi: { myInvites: vi.fn(), acceptMyInvite: vi.fn(), declineMyInvite: vi.fn(), switchTeam: vi.fn() } };
});
vi.mock("./workspace-shell", () => ({ useWorkspace: vi.fn(), openCurrentTeam: vi.fn() }));

const user: CurrentUser = {
  id: "user", name: "Alex", email: "alex@example.test", picture_url: null, account_role: "admin_user",
  role: "contributor", role_label: "Contributor",
  permissions: { create_team: true, manage_team: false, onboard_projects: false, start_fix: true, push_branch: false, raise_pr: false, close_pr: false, view_activity: false },
  org: { id: "team-1", name: "Existing team", domain: null, is_personal: false },
  teams: [
    { id: "team-1", name: "Existing team", role: "contributor", is_current: true, is_personal: false, member_count: 2, project_count: 1, created_at: "" },
    { id: "personal", name: "Private workspace", role: "super_admin", is_current: false, is_personal: true, member_count: 1, project_count: 0, created_at: "" },
  ],
  sign_in_methods: ["password"], connections: [], email_verified: true,
  session: { id: "session", access_ttl_minutes: 15, refresh_idle_days: 7, refresh_max_days: 30 },
};
const invite: IncomingInvite = {
  id: "invite-1", org_id: "team-2", org_name: "Payments",
  email: user.email, role: "developer", invited_by: { name: "Team owner", email: "owner@example.test" },
  created_at: "2026-12-03T10:00:00Z", expires_at: "2099-12-10T10:00:00Z", expired: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(useWorkspace).mockReturnValue({ user, projects: [], runs: [], workspaceReady: true, refresh: vi.fn(), reloadUser: vi.fn() });
  vi.mocked(teamApi.myInvites).mockResolvedValue({ items: [invite] });
});

it("shows every joined team and incoming invitations to a Contributor without team-admin permission", async () => {
  render(<TeamMemberships />);
  expect(screen.getByText("Existing team")).toBeInTheDocument();
  expect(screen.getByText("Private workspace")).toBeInTheDocument();
  expect(screen.getByText("Current workspace")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Accept invitation to Payments" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Decline invitation to Payments" })).toBeEnabled();
  expect(screen.getByText(/Invited by Team owner/)).toBeInTheDocument();
  expect(teamApi.acceptMyInvite).not.toHaveBeenCalled();
  expect(teamApi.switchTeam).not.toHaveBeenCalled();
});

it("accepts only after the user clicks and reloads the team page to show the new membership", async () => {
  vi.mocked(teamApi.acceptMyInvite).mockResolvedValue({ org_id: invite.org_id, org_name: invite.org_name, role: invite.role });
  render(<TeamMemberships />);
  fireEvent.click(await screen.findByRole("button", { name: "Accept invitation to Payments" }));
  await waitFor(() => expect(teamApi.acceptMyInvite).toHaveBeenCalledExactlyOnceWith(invite.id));
  expect(openCurrentTeam).toHaveBeenCalledExactlyOnceWith("/team");
  expect(teamApi.declineMyInvite).not.toHaveBeenCalled();
});

it("declines and removes an invitation without joining or switching teams", async () => {
  vi.mocked(teamApi.declineMyInvite).mockResolvedValue(undefined);
  render(<TeamMemberships />);
  fireEvent.click(await screen.findByRole("button", { name: "Decline invitation to Payments" }));
  expect(await screen.findByText("No pending invitations for you.")).toBeInTheDocument();
  expect(teamApi.declineMyInvite).toHaveBeenCalledExactlyOnceWith(invite.id);
  expect(teamApi.acceptMyInvite).not.toHaveBeenCalled();
  expect(openCurrentTeam).not.toHaveBeenCalled();
  expect(screen.getByText("Existing team")).toBeInTheDocument();
});

it("keeps a failed acceptance visible and does not switch the team", async () => {
  vi.mocked(teamApi.acceptMyInvite).mockRejectedValue(new Error("This invitation has expired"));
  render(<TeamMemberships />);
  fireEvent.click(await screen.findByRole("button", { name: "Accept invitation to Payments" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("This invitation has expired");
  expect(screen.getByRole("button", { name: "Accept invitation to Payments" })).toBeEnabled();
  expect(openCurrentTeam).not.toHaveBeenCalled();
});

it("shows load failures explicitly and refreshes instead of claiming there are no invitations", async () => {
  vi.mocked(teamApi.myInvites).mockRejectedValueOnce(new Error("Unable to load invitations"));
  render(<TeamMemberships />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Unable to load invitations");
  expect(screen.queryByText("No pending invitations for you.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Refresh invitations" }));
  expect(await screen.findByRole("button", { name: "Accept invitation to Payments" })).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("switches only to a team the user explicitly selects", async () => {
  vi.mocked(teamApi.switchTeam).mockResolvedValue({ team_id: "personal", role: "super_admin" });
  render(<TeamMemberships />);
  await screen.findByRole("button", { name: "Accept invitation to Payments" });
  fireEvent.click(screen.getByRole("button", { name: "Switch to Private workspace" }));
  await waitFor(() => expect(teamApi.switchTeam).toHaveBeenCalledExactlyOnceWith("personal"));
  expect(openCurrentTeam).toHaveBeenCalledWith("/team");
});

it("filters workspaces without hiding invitations or switching implicitly", async () => {
  render(<TeamMemberships />);
  await screen.findByRole("button", { name: "Accept invitation to Payments" });
  fireEvent.change(screen.getByRole("searchbox", { name: "Search workspaces" }), { target: { value: "PRIVATE" } });
  expect(screen.queryByText("Existing team")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Switch to Private workspace" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Accept invitation to Payments" })).toBeEnabled();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "not joined" } });
  expect(screen.getByText("No workspaces match your search.")).toBeInTheDocument();
  expect(teamApi.switchTeam).not.toHaveBeenCalled();
});
