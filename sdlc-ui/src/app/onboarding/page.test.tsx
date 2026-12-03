import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import OnboardingPage from "./page";
import { api, type JiraProjectOption, type Project } from "@/lib/api";

const { replace, push, router } = vi.hoisted(() => {
  const replace = vi.fn();
  const push = vi.fn();
  return { replace, push, router: { replace, push } };
});
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/api", () => ({
  ApiError: class ApiError extends Error { constructor(message: string, public status: number) { super(message); } },
  publishTeamChange: vi.fn(),
  api: {
    me: vi.fn(), connections: vi.fn(), projects: vi.fn(), githubApp: vi.fn(),
    onboarding: vi.fn(), updateOnboarding: vi.fn(), repositories: vi.fn(),
    jiraProjects: vi.fn(), connectTicketSystem: vi.fn(),
  },
}));
vi.mock("../components/team-setup-form", () => ({ TeamSetupForm: () => <div>Team setup form</div> }));
vi.mock("../components/repository-picker", () => ({ RepositoryPicker: () => <div>Repository picker</div> }));

beforeEach(() => {
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  window.history.replaceState(null, "", "/onboarding");
  vi.mocked(api.me).mockResolvedValue({
    email: "owner@example.test", org: { id: "personal", name: "Personal", is_personal: true },
    teams: [], role_label: "Admin user", permissions: { onboard_projects: true },
  } as never);
  vi.mocked(api.connections).mockResolvedValue({ items: [] });
  vi.mocked(api.projects).mockResolvedValue({ items: [] });
  vi.mocked(api.githubApp).mockResolvedValue({ installation: null } as never);
  vi.mocked(api.onboarding).mockResolvedValue({ step: "source" });
  vi.mocked(api.updateOnboarding).mockImplementation(async (step) => ({ step }));
  vi.mocked(api.jiraProjects).mockResolvedValue({ items: [] });
});

it("persists skipped steps and completes without creating a team", async () => {
  render(<OnboardingPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Skip this step" }));
  await screen.findByText("Link a ticket system");
  expect(api.updateOnboarding).toHaveBeenCalledWith("jira");
  fireEvent.click(screen.getByRole("button", { name: "Skip this step" }));
  await screen.findByText("Team setup form");
  expect(api.updateOnboarding).toHaveBeenCalledWith("team");
  fireEvent.click(screen.getByRole("button", { name: /Continue personal-only/ }));
  await waitFor(() => expect(api.updateOnboarding).toHaveBeenCalledWith("complete"));
  expect(push).toHaveBeenCalledWith("/chat");
});

it("shows non-authentication errors instead of redirecting to login", async () => {
  vi.mocked(api.me).mockRejectedValue(new Error("Service unavailable"));
  render(<OnboardingPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Service unavailable");
  expect(replace).not.toHaveBeenCalled();
});

it("resumes the saved step rather than an old OAuth return parameter", async () => {
  window.history.replaceState(null, "", "/onboarding?step=1&connected=github");
  vi.mocked(api.onboarding).mockResolvedValue({ step: "team" });
  render(<OnboardingPage />);
  expect(await screen.findByText("Team setup form")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Continue personal-only/ })).toBeInTheDocument();
});

const jiraProject: JiraProjectOption = {
  id: "10001", key: "PAY", name: "Payments", cloud_id: "site-a",
  site_url: "https://first.atlassian.net", site_name: "First site",
};

function connectedJira() {
  vi.mocked(api.onboarding).mockResolvedValue({ step: "jira" });
  vi.mocked(api.connections).mockResolvedValue({ items: [{
    id: "connection", provider: "atlassian", account_name: "owner@example.test",
    scopes: "read:jira-work", metadata: {}, connected_at: "",
  }] });
  const project: Project = {
    id: "repository-project", name: "My repository", description: null, default_branch: "main", created_at: "",
    repository: { provider: "github", url: "https://github.com/example/repo", owner: "example", name: "repo", azure_project: null, branches: ["main"] },
    ticket_system: null, run_config: {}, policy: {}, repo_memory: "",
  };
  vi.mocked(api.projects).mockResolvedValue({ items: [project] });
  vi.mocked(api.connectTicketSystem).mockResolvedValue({
    project_id: project.id, provider: "jira", project_key: "PAY", site_url: "https://second.atlassian.net",
    remote_project_name: "Payments", acceptance_criteria_field: null,
  });
}

it("lists OAuth projects and links the selected project with its matching Jira site", async () => {
  connectedJira();
  vi.mocked(api.jiraProjects).mockResolvedValue({ items: [
    jiraProject, { ...jiraProject, cloud_id: "site-b", site_url: "https://second.atlassian.net", site_name: "Second site" },
  ] });
  render(<OnboardingPage />);
  const select = await screen.findByRole("combobox", { name: "Jira project" });
  await waitFor(() => expect(select).toBeEnabled());
  expect(screen.getByRole("button", { name: "Link and continue" })).toBeDisabled();
  expect(screen.queryByRole("textbox", { name: /Jira project key|Jira site/ })).not.toBeInTheDocument();
  fireEvent.keyDown(select, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Payments (PAY) · Second site" }));
  fireEvent.click(screen.getByRole("button", { name: "Link and continue" }));
  await screen.findByText("Team setup form");
  expect(api.connectTicketSystem).toHaveBeenCalledWith({
    project_id: "repository-project", provider: "jira", project_key: "PAY", jira_site: "site-b",
  });
  expect(api.updateOnboarding).toHaveBeenCalledWith("team");
});

it("automatically selects the only accessible Jira project after OAuth", async () => {
  connectedJira();
  vi.mocked(api.jiraProjects).mockResolvedValue({ items: [jiraProject] });
  render(<OnboardingPage />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Link and continue" })).toBeEnabled());
  expect(screen.getByRole("combobox", { name: "Jira project" })).toHaveTextContent("Payments (PAY)");
  expect(api.connectTicketSystem).not.toHaveBeenCalled();
});

it("shows discovery errors, allows retry, and does not advance when linking fails", async () => {
  connectedJira();
  vi.mocked(api.jiraProjects).mockRejectedValueOnce(new Error("Jira denied access")).mockResolvedValueOnce({ items: [jiraProject] });
  vi.mocked(api.connectTicketSystem).mockRejectedValue(new Error("Project access was revoked"));
  render(<OnboardingPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Jira denied access");
  expect(screen.getByRole("button", { name: "Link and continue" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading projects" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Link and continue" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Link and continue" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Project access was revoked");
  expect(api.updateOnboarding).not.toHaveBeenCalled();
  expect(screen.queryByText("Team setup form")).not.toBeInTheDocument();
});

it("explains an empty Jira listing instead of enabling a nonfunctional link button", async () => {
  connectedJira();
  render(<OnboardingPage />);
  expect(await screen.findByText(/No accessible Jira projects were found/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Link and continue" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Reconnect Atlassian" })).toBeEnabled();
});
