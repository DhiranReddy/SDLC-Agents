import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { productionApi, type ReleaseBundle } from "@/lib/production-api";
import ProductionInsightsPage from "./page";

const state = vi.hoisted(() => ({ role: "super_admin", projects: [{ id: "project", name: "Example" }] }));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "project" }) }));
vi.mock("../../../../components/workspace-shell", () => ({
  useWorkspace: () => ({
    projects: state.projects, runs: [], workspaceReady: true,
    user: { role: state.role, permissions: { push_branch: state.role !== "contributor" } },
  }),
}));
const bundle: ReleaseBundle = {
  id: "bundle", version: "v1", environment: "production", status: "draft",
  content: { source_runs: [], deployment_checks: ["Smoke test"], rollback_instructions: "Restore the previous artifact.", notice: "Internal only" },
  content_hash: "a".repeat(64), created_at: "2026-12-03T00:00:00Z", published_at: null, markdown: "# v1",
};
afterEach(() => { vi.restoreAllMocks(); state.role = "super_admin"; });
it("does not publish until the exact bundle and checklist are explicitly confirmed", async () => {
  vi.spyOn(productionApi, "bundles").mockResolvedValue({ items: [bundle] });
  const publish = vi.spyOn(productionApi, "publish").mockResolvedValue({ ...bundle, status: "published" });
  const user = userEvent.setup();
  render(<ProductionInsightsPage />);
  await user.click(await screen.findByRole("button", { name: "Review publication" }));
  const confirmation = screen.getByRole("button", { name: "Confirm and publish bundle" });
  expect(confirmation).toBeDisabled();
  expect(publish).not.toHaveBeenCalled();
  await user.click(screen.getByLabelText("I reviewed the deployment checks and rollback instructions."));
  await user.click(confirmation);
  expect(publish).toHaveBeenCalledWith("project", bundle);
  expect(await screen.findByText("v1 · production · published")).toBeInTheDocument();
});
it("keeps a failed publication visible for correction instead of claiming success", async () => {
  vi.spyOn(productionApi, "bundles").mockResolvedValue({ items: [bundle] });
  vi.spyOn(productionApi, "publish").mockRejectedValue(new Error("Source evidence changed"));
  const user = userEvent.setup();
  render(<ProductionInsightsPage />);
  await user.click(await screen.findByRole("button", { name: "Review publication" }));
  await user.click(screen.getByLabelText("I reviewed the deployment checks and rollback instructions."));
  await user.click(screen.getByRole("button", { name: "Confirm and publish bundle" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Source evidence changed");
  expect(screen.getByText("v1 · production · draft")).toBeInTheDocument();
});
