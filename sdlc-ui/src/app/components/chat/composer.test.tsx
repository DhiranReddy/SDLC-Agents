import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Composer } from "./composer";

function Harness({ onSubmit = vi.fn() }: { onSubmit?: (raw: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <TooltipProvider>
      <Composer
        value={value}
        onChange={setValue}
        onSubmit={onSubmit}
        onAction={vi.fn()}
        sending={false}
        variant="docked"
        options={null}
        model=""
        onModelChange={vi.fn()}
        toolGroups={[]}
        onToolGroupsChange={vi.fn()}
        mcpServers={[]}
        onMcpServersChange={vi.fn()}
        projects={[]}
        projectId={null}
        onProjectChange={vi.fn()}
        openMenu={null}
        onOpenMenuChange={vi.fn()}
        attachments={[]}
        onAddFiles={vi.fn()}
        onRemoveAttachment={vi.fn()}
        streaming={false}
        onStop={vi.fn()}
      />
    </TooltipProvider>
  );
}

describe("Composer slash menu", () => {
  it("opens on / and Enter on a command with a required argument fills it in instead of sending", () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    const input = screen.getByLabelText("Message the agent");
    expect(screen.queryByRole("listbox", { name: "Commands" })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "/" } });
    const menu = screen.getByRole("listbox", { name: "Commands" });
    expect(menu).toBeInTheDocument();
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("/fix");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("/fix ");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox", { name: "Commands" })).not.toBeInTheDocument();
  });

  it("is a combobox whose active option follows the arrow keys", () => {
    render(<Harness />);
    const input = screen.getByRole("combobox", { name: "Message the agent" });
    expect(input).toHaveAttribute("aria-expanded", "false");
    fireEvent.change(input, { target: { value: "/" } });
    const listbox = screen.getByRole("listbox", { name: "Commands" });
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", listbox.id);
    const options = screen.getAllByRole("option");
    expect(input).toHaveAttribute("aria-activedescendant", options[0].id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[1].id);
    expect(options[1]).toHaveAttribute("aria-selected", "true");
  });

  it("Escape dismisses the menu", () => {
    render(<Harness />);
    const input = screen.getByLabelText("Message the agent");
    fireEvent.change(input, { target: { value: "/ru" } });
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("/runs");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Commands" })).not.toBeInTheDocument();
  });
});
