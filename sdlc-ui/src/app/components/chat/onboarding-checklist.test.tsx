import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { OnboardingChecklist } from "./onboarding-checklist";

it("guides a new workspace to connect a repository and tracker", () => {
  const { rerender } = render(<OnboardingChecklist projects={[]} hasRun={false} />);
  expect(screen.getByRole("link", { name: "Connect a repository" })).toHaveAttribute("href", "/onboarding");
  expect(screen.getByRole("link", { name: "Link a ticket system" })).toHaveAttribute("href", "/onboarding");

  rerender(<OnboardingChecklist projects={[{ id: "project-1", ticket_system: null }]} hasRun={false} />);
  expect(screen.getByRole("link", { name: "Link a ticket system" })).toHaveAttribute("href", "/onboarding?step=2&project_id=project-1");
  expect(screen.getByText("Connect a repository")).toHaveTextContent("complete");

  rerender(<OnboardingChecklist projects={[{ id: "project-1", ticket_system: { provider: "jira", site_url: "https://example.test", project_key: "EX" } }]} hasRun />);
  expect(screen.queryByRole("region", { name: "Getting started" })).not.toBeInTheDocument();
});
