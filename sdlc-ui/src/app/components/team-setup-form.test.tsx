import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { TeamSetupForm } from "./team-setup-form";
import { teamApi } from "@/lib/team-api";
import { api } from "@/lib/api";

vi.mock("@/lib/team-api", async () => ({
  ...await import("@/lib/roles"),
  teamApi: { createTeam: vi.fn(), personalProjects: vi.fn(), enablePersonalProject: vi.fn() },
}));
vi.mock("@/lib/api", () => ({
  api: { projects: vi.fn() },
  publishTeamChange: vi.fn(),
  ApiError: class ApiError extends Error { status = 400; },
}));

beforeEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(teamApi.personalProjects).mockResolvedValue({ items: [{ id: "p1", name: "Private project", repository_url: "https://example.test/repo" }] });
  vi.mocked(api.projects).mockResolvedValue({ items: [] });
});

it("retries an uncertain creation with the same request and explicitly enables a personal project", async () => {
  const done = vi.fn();
  vi.mocked(teamApi.createTeam)
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce({ id: "team", name: "My team", role: "super_admin", is_current: true, is_personal: false, member_count: 1, project_count: 0, created_at: "", invitations: [] });
  vi.mocked(teamApi.enablePersonalProject).mockResolvedValue({ id: "new-project", name: "Private project" });
  render(<TeamSetupForm email="owner@example.test" onDone={done} />);
  expect(screen.getByDisplayValue("owner@example.test")).toHaveAttribute("readonly");
  fireEvent.change(screen.getByLabelText("Team name"), { target: { value: "My team" } });
  fireEvent.click(screen.getByRole("button", { name: "Create team" }));
  expect(await screen.findByText("Connection lost")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry creation" }));
  await screen.findByText("Private project");
  expect(vi.mocked(teamApi.createTeam).mock.calls[0]).toEqual(vi.mocked(teamApi.createTeam).mock.calls[1]);
  fireEvent.click(screen.getByRole("checkbox", { name: /Private project/ }));
  fireEvent.click(screen.getByRole("button", { name: "Enable selected projects" }));
  await waitFor(() => expect(teamApi.enablePersonalProject).toHaveBeenCalledWith("p1"));
  await screen.findByText(/enabled/);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
});

it("finishes immediately when there are no invitations or personal projects", async () => {
  const done = vi.fn();
  vi.mocked(teamApi.personalProjects).mockResolvedValue({ items: [] });
  vi.mocked(teamApi.createTeam).mockResolvedValue({ id: "team", name: "My team", role: "super_admin", is_current: true, is_personal: false, member_count: 1, project_count: 0, created_at: "", invitations: [] });
  render(<TeamSetupForm email="owner@example.test" onDone={done} />);
  fireEvent.change(screen.getByLabelText("Team name"), { target: { value: "My team" } });
  fireEvent.click(screen.getByRole("button", { name: "Create team" }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(teamApi.enablePersonalProject).not.toHaveBeenCalled();
});

it("shows member emails and roles immediately and submits multiple roles without empty rows", async () => {
  vi.mocked(teamApi.createTeam).mockResolvedValue({ id: "team", name: "My team", role: "super_admin", is_current: true, is_personal: false, member_count: 1, project_count: 0, created_at: "", invitations: [] });
  render(<TeamSetupForm email="owner@example.test" onDone={vi.fn()} />);
  expect(screen.getByRole("textbox", { name: "Your email" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Your role" })).toHaveValue("Super admin");
  expect(screen.getByRole("textbox", { name: "Your role" })).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "Team name" }), { target: { value: "My team" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Member 1 email" }), { target: { value: "developer@example.test" } });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Member 1 role" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /^Solution developer/ }));
  fireEvent.click(screen.getByRole("button", { name: "Add another member" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Member 2 email" }), { target: { value: "admin@example.test" } });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Member 2 role" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /^Super admin/ }));
  fireEvent.click(screen.getByRole("button", { name: "Add another member" }));
  fireEvent.click(screen.getByRole("button", { name: "Create team" }));
  await waitFor(() => expect(teamApi.createTeam).toHaveBeenCalledWith("My team", {
    request_id: expect.any(String),
    invitations: [
      { email: "developer@example.test", role: "developer" },
      { email: "admin@example.test", role: "super_admin" },
    ],
  }));
});
