"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { evidenceApi, saveEvidenceBlob, type ExecutionEvidence } from "@/lib/evidence-api";

export function RunEvidence({ runId }: { runId: string }) {
  const [evidence, setEvidence] = useState<ExecutionEvidence | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  async function load() {
    setBusy(true); setError(""); setPlaying(false);
    try { setEvidence(await evidenceApi.get(runId)); setPosition(0); }
    catch (reason) { setEvidence(null); setError(reason instanceof Error ? reason.message : "Evidence unavailable"); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!playing || !evidence) return;
    const timer = window.setInterval(() => setPosition((previous) => {
      if (previous >= evidence.events.length - 1) { setPlaying(false); return previous; }
      return previous + 1;
    }), 1000);
    return () => window.clearInterval(timer);
  }, [playing, evidence]);
  const visible = evidence?.run_id === runId ? evidence : null;
  const event = visible?.events[position];
  async function download(id: string, name: string) {
    setError("");
    try { saveEvidenceBlob(await evidenceApi.artifact(runId, id), name); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Artifact unavailable"); }
  }
  return <Card>
    <CardHeader><CardTitle>Execution evidence</CardTitle>
      <CardDescription>Replay recorded events, checks and diff metadata; this is not model reasoning. Screenshots may contain sensitive information and cannot be guaranteed text-redacted.</CardDescription></CardHeader>
    <CardContent className="space-y-3">
      <Button variant="outline" disabled={busy} onClick={() => void load()}>{busy ? "Loading..." : visible ? "Refresh evidence" : "Load evidence"}</Button>
      {error && <p role="alert" className="text-sm text-destructive">{error} <button className="underline" onClick={() => void load()}>Retry</button></p>}
      {visible && <div className="space-y-3 text-sm">
        <p>Source commit: <span className="break-all font-mono">{visible.source_sha ?? "Not recorded"}</span></p>
        {visible.expired && <p role="status">Some evidence may have expired under the {visible.provenance.retention_days}-day retention policy.</p>}
        {(visible.truncated || visible.diff.truncated) && <p role="status">Evidence was truncated; this replay may be incomplete.</p>}
        <Button variant="outline" onClick={() => saveEvidenceBlob(new Blob([JSON.stringify(visible, null, 2)], { type: "application/json" }), `run-evidence-${runId}.json`)}>Download evidence JSON</Button>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!event || position === 0} onClick={() => { setPlaying(false); setPosition((n) => Math.max(0, n - 1)); }}>Previous</Button>
          <Button variant="outline" disabled={!event} onClick={() => { if (!playing && position >= visible.events.length - 1) setPosition(0); setPlaying((value) => !value); }}>{playing ? "Pause" : "Play"}</Button>
          <Button variant="outline" disabled={!event || position >= visible.events.length - 1} onClick={() => { setPlaying(false); setPosition((n) => n + 1); }}>Next</Button>
        </div>
        {event ? <div aria-live="polite"><p>Event {position + 1} of {visible.events.length} · {event.created_at} · {event.step} · {event.level}</p>
          <p className="whitespace-pre-wrap break-words">{event.message}</p>
          {event.data !== null && <pre className="whitespace-pre-wrap break-all">{JSON.stringify(event.data, null, 2)}</pre>}
          {event.data_truncated && <p>Event details truncated.</p>}</div> : <p>No retained events.</p>}
        <details><summary>Checks and diff metadata</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify({ checks: visible.checks, diff: visible.diff }, null, 2)}</pre></details>
        <div><p>Artifacts</p>{visible.artifacts.length === 0 ? <p>No retained artifacts for this commit.</p> : <ul>{visible.artifacts.map((artifact) =>
          <li key={artifact.id}><button className="underline" onClick={() => void download(artifact.id, artifact.name)}>{artifact.name}</button> · {artifact.kind} · {artifact.bytes} bytes</li>)}</ul>}</div>
      </div>}
    </CardContent>
  </Card>;
}
