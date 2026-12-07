import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LiveWorkspace } from "./live-workspace";
import { WorkspaceShell } from "./workspace-shell";
import { TooltipProvider } from "@/components/ui/tooltip";
import TeamPage from "../(workspace)/team/page";

const shell = vi.hoisted(() => ({
  me: vi.fn(), projects: vi.fn(), runs: vi.fn(),
  members: vi.fn(), invites: vi.fn(), myInvites: vi.fn(),
  router: { replace: vi.fn(), push: vi.fn() },
}));

vi.mock("next/navigation", () => ({ usePathname: () => "/chat", useRouter: () => shell.router }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light", setTheme: vi.fn() }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { ...actual.api, me: shell.me, projects: shell.projects, runs: shell.runs } };
});
vi.mock("@/lib/team-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/team-api")>();
  return { ...actual, teamApi: { ...actual.teamApi, members: shell.members, invites: shell.invites, myInvites: shell.myInvites } };
});

vi.mock("./run-review", () => ({ RunDiffReview: () => <div>Recorded diff snapshot</div> }));
vi.mock("./private-run-preview", () => ({ PrivateRunPreview: () => <div>Private preview controls</div> }));
vi.mock("./run-evidence", () => ({ RunEvidence: () => <div>Retained execution evidence</div> }));
vi.mock("./repo-intelligence", () => ({ RepoIntelligence: () => <div>Commit-aware search</div> }));

it("switches real legacy-compatible terminal and file evidence without inventing executed commands", () => {
  render(<LiveWorkspace run={{ id: "run-1", status: "failed", commit_sha: null }} canExecute={false} events={[
    { id: 1, run_id: "run-1", step: "sandbox_output", level: "info", message: "Output", created_at: "2026-12-03T10:00:00Z", data: { name: "test", stream: "stderr", output: "Actual test failure" } },
    { id: 2, run_id: "run-1", step: "file_change", level: "info", message: "File updated", created_at: "2026-12-03T10:00:01Z", data: { operation: "updated", path: "src/example.ts" } },
  ]} />);
  expect(screen.getByText(/No published commit yet/)).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Terminal" }), { button: 0, ctrlKey: false });
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
  expect(screen.getByRole("log", { name: "Live sandbox output" })).toHaveTextContent("Actual test failure");
  expect(screen.queryByLabelText("Recorded command outcomes")).not.toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Files" }), { button: 0, ctrlKey: false });
  fireEvent.click(screen.getByRole("tab", { name: "Files" }));
  expect(screen.getByText("src/example.ts")).toBeInTheDocument();
});

afterEach(() => vi.unstubAllGlobals());

it("offers create team in a personal workspace without team management permission", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  shell.me.mockResolvedValue({
    id: "user", name: "Alex", email: "alex@example.com", picture_url: null,
    role: "super_admin", role_label: "Admin user", org: { id: "personal", name: "Personal", is_personal: true },
    teams: [{ id: "personal", name: "Personal", role: "super_admin", is_personal: true, is_current: true }],
    permissions: { create_team: true, manage_team: false, onboard_projects: true, view_activity: true },
  });

  shell.projects.mockResolvedValue({ items: [] });
  shell.runs.mockResolvedValue({ items: [] });
  render(<TooltipProvider><WorkspaceShell><div>Workspace content</div></WorkspaceShell></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /^Switch workspace: Personal/ }));
  const switcher = await screen.findByRole("dialog", { name: "Workspace switcher" });
  expect(within(switcher).queryByRole("button", { name: "Projects" })).not.toBeInTheDocument();
  expect(within(switcher).queryByRole("button", { name: "Onboard projects" })).not.toBeInTheDocument();
  expect(screen.queryByText("Continue setup")).not.toBeInTheDocument();
  fireEvent.click(within(switcher).getByRole("button", { name: "New workspace" }));
  expect(await screen.findByRole("dialog", { name: "Create a team" })).toBeInTheDocument();
});

it.each([
  { personal: true, role: "super_admin", label: "Admin user" },
  { personal: false, role: "developer", label: "Solution developer" },
])("shows a direct Create team button on the team page for $label", async ({ personal, role, label }) => {
  shell.me.mockResolvedValue({
    id: "user", name: "Alex", email: "alex@example.com", picture_url: null,
    role, role_label: label, org: { id: "workspace", name: "Workspace", is_personal: personal },
    teams: [{ id: "workspace", name: "Workspace", role, is_personal: personal, is_current: true }],
    permissions: { create_team: true, manage_team: false, onboard_projects: personal, view_activity: personal },
  });
  shell.projects.mockResolvedValue({ items: [] });
  shell.runs.mockResolvedValue({ items: [] });
  shell.members.mockResolvedValue({ items: [] });
  shell.myInvites.mockResolvedValue({ items: [] });
  render(<TooltipProvider><WorkspaceShell><TeamPage /></WorkspaceShell></TooltipProvider>);
  const create = await screen.findByRole("button", { name: "Create team" });
  expect(screen.queryByRole("button", { name: "Invite member" })).not.toBeInTheDocument();
  fireEvent.click(create);
  expect(await screen.findByRole("dialog", { name: "Create a team" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Team name" })).toBeInTheDocument();
});
