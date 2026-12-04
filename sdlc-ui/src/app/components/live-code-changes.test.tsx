import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { ChatProgress } from "@/lib/api";
import { LiveCodeChanges } from "./live-code-changes";

function edit(id: number, path: string, text: string, runId = "run-one"): ChatProgress {
  return {
    id, run_id: runId, step: "file_change", level: "info", message: `updated ${path}`, created_at: "2026-12-04T06:00:00Z",
    data: {
      kind: "file_change", path, operation: "updated",
      diff: { truncated: false, files: [{
        path, previous_path: null, binary: false,
        lines: [
          { kind: "removed", old_line: 12, new_line: null, text: "return oldValue;" },
          { kind: "added", old_line: null, new_line: 12, text },
        ],
      }] },
    },
  };
}

it("follows actual saved file contents and line numbers while allowing a different file to stay selected", () => {
  const first = edit(1, "src/account.ts", "return newValue;");
  const second = edit(2, "src/account.test.ts", "expect(value).toBe(true);");
  const { rerender } = render(<LiveCodeChanges fallbackRunId="run-one" events={[first]} />);
  const table = screen.getByRole("table", { name: "Changed lines in src/account.ts" });
  expect(within(table).getByText("return oldValue;")).toBeInTheDocument();
  expect(within(table).getByText("return newValue;")).toBeInTheDocument();
  expect(within(table).getAllByText("12")).toHaveLength(2);
  rerender(<LiveCodeChanges fallbackRunId="run-one" events={[first, second]} />);
  expect(screen.getByRole("table", { name: "Changed lines in src/account.test.ts" })).toHaveTextContent("expect(value).toBe(true);");
  fireEvent.change(screen.getByLabelText("Edited file"), { target: { value: "run-one:src/account.ts" } });
  rerender(<LiveCodeChanges fallbackRunId="run-one" events={[first, second, edit(3, "src/other.ts", "newest();")]} />);
  expect(screen.getByRole("table", { name: "Changed lines in src/account.ts" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Follow latest" }));
  expect(screen.getByRole("table", { name: "Changed lines in src/other.ts" })).toHaveTextContent("newest();");
});

it("replaces a file's previous snapshot, distinguishes runs and does not render repository markup", () => {
  const first = edit(1, "same.ts", "first();");
  const second = edit(2, "same.ts", "<script>unsafe()</script>");
  const { container, rerender } = render(<LiveCodeChanges fallbackRunId="run-one" events={[first, second]} />);
  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(screen.queryByText("first();")).not.toBeInTheDocument();
  expect(screen.getByText("<script>unsafe()</script>")).toBeInTheDocument();
  expect(container.querySelector("script")).toBeNull();
  rerender(<LiveCodeChanges fallbackRunId="run-one" events={[first, second, edit(3, "same.ts", "anotherRun();", "run-two")]} />);
  expect(screen.getAllByRole("option")).toHaveLength(2);
});

it("explicitly describes missing, binary, reverted, truncated and capped edit content", () => {
  const base = edit(1, "file.ts", "updated();");
  const show = (data: unknown) => <LiveCodeChanges fallbackRunId="run-one" events={[{ ...base, data }]} />;
  const { rerender } = render(show({ path: "file.ts", operation: "updated" }));
  expect(screen.getByText(/Older runs contain filenames only/)).toBeInTheDocument();
  rerender(show({ path: "file.ts", diff: { truncated: false, files: [] } }));
  expect(screen.getByText(/No text changes remain against the base/)).toBeInTheDocument();
  rerender(show({ path: "file.ts", diff: { truncated: false, files: [{ path: "file.ts", previous_path: null, binary: true, lines: [] }] } }));
  expect(screen.getByText("Binary content is not displayed.")).toBeInTheDocument();
  rerender(show({ path: "file.ts", diff: { truncated: true, files: [] } }));
  expect(screen.getByRole("status")).toHaveTextContent("truncated");
  rerender(show({ path: "file.ts", diff: null, diff_unavailable: "Live code display limit reached for this run." }));
  expect(screen.getByRole("status")).toHaveTextContent("display limit reached");
});

it("uses the owning run id when an event omits it", () => {
  const malformed = edit(1, "src/account.ts", "return newValue;");
  Reflect.deleteProperty(malformed, "run_id");
  render(<LiveCodeChanges fallbackRunId="run-fallback" events={[malformed]} />);
  expect(screen.getByRole("option")).toHaveTextContent("run run-fall");
  expect(screen.getByRole("table", { name: "Changed lines in src/account.ts" })).toBeInTheDocument();
});
