import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown";

const path = "/runs/343c003a-3d42-4dbd-9346-67827686acfe";

describe("chat run navigation", () => {
  it.each([
    `${window.location.origin}${path}`,
    `[Review this run](${path})`,
  ])("renders a named navigation button instead of a raw run URL: %s", (message) => {
    render(<Markdown>{message}</Markdown>);
    const link = screen.getByRole("link", { name: "View fix run" });
    expect(link).toHaveAttribute("href", path);
    expect(link).toHaveAttribute("data-slot", "button");
    expect(screen.queryByText(`${window.location.origin}${path}`)).not.toBeInTheDocument();
  });

  it("does not reinterpret external lookalike run URLs or other links", () => {
    const external = `https://unrelated.example${path}`;
    render(<Markdown>{`${external}\n\n[Pull request](https://github.com/example/project/pull/42)`}</Markdown>);
    expect(screen.getByRole("link", { name: external })).toHaveAttribute("href", external);
    expect(screen.getByRole("link", { name: "Pull request" })).toHaveAttribute("href", "https://github.com/example/project/pull/42");
    expect(screen.queryByRole("link", { name: "View fix run" })).not.toBeInTheDocument();
  });
});
