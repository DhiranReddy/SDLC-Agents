"use client";

import { useId, useState } from "react";
import { FileDiff } from "lucide-react";
import type { ChatProgress } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DiffLines, type DiffFile } from "./diff-lines";

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const lineNumber = (value: unknown) => value === null || typeof value === "number" && Number.isInteger(value) && value >= 0;
const isDiffFile = (value: unknown): value is DiffFile => record(value) && typeof value.path === "string"
  && (value.previous_path === null || typeof value.previous_path === "string") && typeof value.binary === "boolean"
  && Array.isArray(value.lines) && value.lines.length <= 160 && value.lines.every((line: unknown) => record(line)
    && ["context", "added", "removed", "hunk"].includes(String(line.kind))
    && lineNumber(line.old_line) && lineNumber(line.new_line) && typeof line.text === "string");

interface LiveEdit {
  key: string;
  runId: string;
  path: string;
  operation: string;
  event: ChatProgress;
  file: DiffFile | null;
  captured: boolean;
  truncated: boolean;
  unavailable: string | null;
}

function liveEdit(event: ChatProgress, fallbackRunId?: string): LiveEdit | null {
  const data = event.data;
  if (event.step !== "file_change" || !record(data) || typeof data.path !== "string") return null;
  const hasEventRunId = typeof event.run_id === "string" && event.run_id.length > 0;
  const runId = hasEventRunId ? event.run_id : fallbackRunId ?? "unknown";
  const diff = record(data.diff) ? data.diff : null;
  const files = diff && Array.isArray(diff.files) && diff.files.every(isDiffFile) ? diff.files : null;
  return {
    key: `${hasEventRunId || fallbackRunId ? runId : `event-${event.id}`}:${data.path}`, runId, path: data.path,
    operation: typeof data.operation === "string" ? data.operation : "changed",
    event, file: files?.[0] ?? null, captured: files !== null, truncated: diff?.truncated === true,
    unavailable: typeof data.diff_unavailable === "string" ? data.diff_unavailable : null,
  };
}

export function LiveCodeChanges({ fallbackRunId, events }: { fallbackRunId?: string; events: ChatProgress[] }) {
  const selectId = useId();
  const [following, setFollowing] = useState(true);
  const [selected, setSelected] = useState("");
  const latest = new Map<string, LiveEdit>();
  for (const event of events) {
    const edit = liveEdit(event, fallbackRunId);
    if (edit) { latest.delete(edit.key); latest.set(edit.key, edit); }
  }
  const edits = [...latest.values()].slice(-20);
  const current = (!following && edits.find((edit) => edit.key === selected)) || edits.at(-1);
  if (!current) return null;

  return (
    <section aria-label="Live code changes" className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold"><FileDiff className="size-4" aria-hidden="true" /> Live code changes</h3>
        <Button size="xs" variant="ghost" aria-pressed={following} onClick={() => {
          setSelected(current.key);
          setFollowing((value) => !value);
        }}>{following ? "Following latest" : "Follow latest"}</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
        <label htmlFor={selectId} className="sr-only">Edited file</label>
        <select id={selectId} value={current.key} onChange={(event) => {
          setSelected(event.target.value);
          setFollowing(false);
        }} className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs" title={current.path}>
          {edits.map((edit) => <option key={edit.key} value={edit.key}>{edit.path} · run {edit.runId.slice(0, 8)}</option>)}
        </select>
        <Badge variant="outline">{current.operation}</Badge>
        <time dateTime={current.event.created_at} className="text-xs text-muted-foreground">{new Date(current.event.created_at).toLocaleTimeString()}</time>
      </div>
      <p className="px-3 pb-2 text-xs text-muted-foreground">Updates after each saved edit. Changes are relative to the run&apos;s base, not keystrokes or a published branch. Showing up to 20 recently edited files; recognizable credentials are redacted.</p>
      {current.unavailable ? <p role="status" className="border-t p-3 text-xs text-muted-foreground">{current.unavailable}</p>
        : current.file?.binary ? <p className="border-t p-3 text-xs text-muted-foreground">Binary content is not displayed.</p>
          : current.file?.lines.length ? <DiffLines file={current.file} className="max-h-64" />
            : <p className="border-t p-3 text-xs text-muted-foreground">{current.captured ? "No text changes remain against the base, or this is a metadata-only change." : "Code content was not recorded for this edit. Older runs contain filenames only."}</p>}
      {current.truncated && <p role="status" className="border-t p-3 text-xs text-muted-foreground">This live snapshot is truncated. Use the final Diff view to review the retained change.</p>}
    </section>
  );
}
