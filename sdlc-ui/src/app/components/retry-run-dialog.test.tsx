import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { RetryRunDialog } from "./retry-run-dialog";

it("requires confirmation and sends edited guidance only when started", async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn().mockResolvedValue(undefined);
  render(<RetryRunDialog ticketId="BUG-42" instructions="Keep the existing API" onRetry={onRetry} />);

  await user.click(screen.getByRole("button", { name: "Retry with guidance" }));
  expect(onRetry).not.toHaveBeenCalled();
  expect(screen.getByText(/may push a branch/)).toBeInTheDocument();
  const guidance = screen.getByRole("textbox", { name: "Guidance for the agent" });
  expect(guidance).toHaveValue("Keep the existing API");
  await user.type(guidance, " and add a test");
  await user.click(screen.getByRole("button", { name: "Start new run" }));

  await waitFor(() => expect(onRetry).toHaveBeenCalledExactlyOnceWith("Keep the existing API and add a test"));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

it("keeps the guidance and displays an error if starting the run fails", async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn().mockRejectedValue(new Error("An active run already exists"));
  render(<RetryRunDialog ticketId="42" instructions={null} onRetry={onRetry} />);
  await user.click(screen.getByRole("button", { name: "Retry with guidance" }));
  await user.type(screen.getByRole("textbox", { name: "Guidance for the agent" }), "Check the tests");
  await user.click(screen.getByRole("button", { name: "Start new run" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("An active run already exists");
  expect(screen.getByRole("textbox", { name: "Guidance for the agent" })).toHaveValue("Check the tests");
});
