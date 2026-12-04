"use client";

import { useState } from "react";
import type { ChatProgress, Run } from "@/lib/api";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { RunDiffReview } from "./run-review";
import { PrivateRunPreview } from "./private-run-preview";
import { RunEvidence } from "./run-evidence";
import { RepoIntelligence } from "./repo-intelligence";
import { isActiveRun } from "./ui";
import { LiveCodeChanges } from "./live-code-changes";

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export function LiveWorkspace({ run, events, canExecute }: { run: Pick<Run, "id" | "status" | "commit_sha">; events: ChatProgress[]; canExecute: boolean }) {
  const [filter, setFilter] = useState("");
  const visible = events.filter((event) => `${event.step} ${event.message} ${event.level}`.toLowerCase().includes(filter.toLowerCase()));
  const output = events.flatMap((event) => record(event.data) && (event.step === "sandbox_output" || event.data.kind === "command_output") && typeof event.data.output === "string"
    ? [{ id: event.id, text: event.data.output, name: String(event.data.name ?? "command"), stream: String(event.data.stream ?? "stdout"), at: event.created_at }] : []);
  const commands = events.flatMap((event) => record(event.data) && event.data.kind === "command_finished"
    ? [{ id: event.id, name: String(event.data.name), status: String(event.data.status), exit: event.data.exit_code, duration: event.data.duration_seconds }] : []);
  const files = new Map<string, string>();
  for (const event of events) if (record(event.data) && (event.step === "file_change" || event.data.kind === "file_change") && typeof event.data.path === "string") files.set(event.data.path, String(event.data.operation));
  const capped = events.some((event) => record(event.data) && event.data.kind === "command_output_truncated");
  return <Card className="min-w-0">
    <CardHeader><CardTitle className="flex flex-wrap items-center justify-between gap-2">Live Workspace <Badge variant="outline">{isActiveRun(run.status) ? "Live activity" : "Recorded activity"}</Badge></CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <p className="break-words text-sm text-muted-foreground">Real recorded events and command outcomes, not simulated progress. {run.commit_sha ? `Published source: ${run.commit_sha}` : "No published commit yet; live edits are a working snapshot."}</p>
      <LiveCodeChanges fallbackRunId={run.id} events={events} />
      <Tabs defaultValue="activity">
        <TabsList aria-label="Run workspace views" className="h-auto w-full flex-wrap justify-start gap-1">
          {["Activity", "Terminal", "Files", "Diff", "Preview", "Evidence", "Intelligence"].map((name) => <TabsTrigger key={name} value={name.toLowerCase()} className="text-foreground/80">{name}</TabsTrigger>)}
        </TabsList>
        <TabsContent value="activity" className="space-y-3 pt-3">
          <Input aria-label="Filter activity" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter recorded activity" />
          {visible.length ? <ol className="max-h-96 space-y-3 overflow-auto">{visible.map((event) => <li key={event.id} className="rounded border p-3">
            <p className="font-medium">{event.step.replaceAll("_", " ")} · {event.level}</p>
            <p className="whitespace-pre-wrap break-words text-sm">{event.message}</p>
            <time className="text-xs text-muted-foreground" dateTime={event.created_at}>{new Date(event.created_at).toLocaleString()}</time>
          </li>)}</ol> : <p>No activity matches your filter.</p>}
        </TabsContent>
        <TabsContent value="terminal" className="space-y-3 pt-3">
          <h3 className="font-semibold">Sandbox output</h3>
          {commands.length > 0 && <ul aria-label="Recorded command outcomes" className="space-y-1 text-sm">{commands.map((command) => <li key={command.id}>
            {command.name}: {command.status} · exit {typeof command.exit === "number" ? command.exit : "not executed"} · {String(command.duration)}s
          </li>)}</ul>}
          {(capped || output.length > 80) && <p role="status">Terminal display is bounded. Some output was truncated or only the latest 80 chunks are shown; use Evidence for retained events.</p>}
          {output.length ? <div role="log" aria-label="Live sandbox output" aria-live="off" className="max-h-96 space-y-3 overflow-auto rounded bg-muted p-3 font-mono text-xs">
            {output.slice(-80).map((entry) => <div key={entry.id}><p className="mb-1 text-muted-foreground">{entry.name} · {entry.stream} · {new Date(entry.at).toLocaleTimeString()}</p><pre className="whitespace-pre-wrap break-words">{entry.text}</pre></div>)}
          </div> : <p>No sandbox output recorded. An edit-only run is not execution evidence.</p>}
        </TabsContent>
        <TabsContent value="files" className="space-y-3 pt-3"><h3 className="font-semibold">Live file changes</h3>
          {files.size ? <ul className="space-y-2">{[...files].map(([file, operation]) => <li className="flex flex-wrap justify-between gap-2" key={file}><code className="break-all text-xs">{file}</code><Badge variant="outline">{operation}</Badge></li>)}</ul> : <p>No live file changes were recorded.</p>}
        </TabsContent>
        <TabsContent value="diff" className="pt-3"><RunDiffReview key={`${run.id}:${run.status}`} runId={run.id} /></TabsContent>
        <TabsContent value="preview" className="pt-3"><PrivateRunPreview runId={run.id} commitSha={run.commit_sha} canExecute={canExecute} /></TabsContent>
        <TabsContent value="evidence" className="pt-3"><RunEvidence runId={run.id} /></TabsContent>
        <TabsContent value="intelligence" className="pt-3"><RepoIntelligence runId={run.id} /></TabsContent>
      </Tabs>
    </CardContent>
  </Card>;
}
