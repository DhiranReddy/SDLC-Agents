"use client";

import { useCallback, useEffect, useState } from "react";
import { workspaceApi, type Preview } from "@/lib/workspace-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function PrivateRunPreview({ runId, commitSha, canExecute }: { runId: string; commitSha: string | null; canExecute: boolean }) {
  const [state, setState] = useState<{ enabled: boolean; reason: string | null; current: Preview | null } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [command, setCommand] = useState("npm run dev");
  const [port, setPort] = useState("3000");
  const [ttl, setTtl] = useState("15");
  const [approved, setApproved] = useState(false);
  const [path, setPath] = useState("/");
  const [browserApproved, setBrowserApproved] = useState(false);
  const [url, setUrl] = useState("");
  const [result, setResult] = useState("");
  const load = useCallback(async () => {
    try { setState(await workspaceApi.status(runId)); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }, [runId]);
  useEffect(() => { void load(); }, [load]);
  const previewId = state?.current?.id;
  const previewState = state?.current?.status;
  useEffect(() => {
    if (!previewId || !previewState || !["starting", "ready"].includes(previewState)) return;
    const timer = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(timer);
  }, [previewId, previewState, load]);
  async function act(action: () => Promise<void>) {
    setBusy(true); setError(""); setResult("");
    try { await action(); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  const current = state?.current;
  return <section aria-label="Private application preview" className="space-y-4">
    <h3 className="font-semibold">Private application preview</h3>
    <p className="text-sm text-muted-foreground">A separate, expiring Docker environment for the exact published commit. No execution on the API host. The gateway supports read-only GET/HEAD, not WebSockets or authenticated application sessions.</p>
    {error && <p role="alert">{error}</p>}
    <Button variant="outline" disabled={busy} onClick={() => void load()}>Refresh preview status</Button>
    {!state && !error && <p role="status">Checking preview infrastructure...</p>}
    {state?.reason && <p role="status">{state.reason}. Preview execution is unavailable, not simulated.</p>}
    {!commitSha && <p>A published commit is required; active and prepared changes cannot be previewed yet.</p>}
    {canExecute && <form className="grid gap-3" onSubmit={(event) => {
      event.preventDefault();
      if (!commitSha || !approved) return;
      void act(async () => {
        await workspaceApi.start(runId, { approved: true, commit_sha: commitSha, command, port: Number(port), ttl_minutes: Number(ttl) });
        setApproved(false); setUrl("");
      });
    }}>
      <Label htmlFor={`preview-command-${runId}`}>Preview start command</Label>
      <Input id={`preview-command-${runId}`} value={command} onChange={(event) => setCommand(event.target.value)} required maxLength={2000} />
      <Label htmlFor={`preview-port-${runId}`}>Application port</Label>
      <Input id={`preview-port-${runId}`} type="number" min={1024} max={65535} value={port} onChange={(event) => setPort(event.target.value)} required />
      <Label htmlFor={`preview-ttl-${runId}`}>Lifetime in minutes</Label>
      <Input id={`preview-ttl-${runId}`} type="number" min={5} max={30} value={ttl} onChange={(event) => setTtl(event.target.value)} required />
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={approved} onChange={(event) => setApproved(event.target.checked)} />
        I approve executing this repository and its configured dependency install. Install network access follows sandbox policy; runtime outbound networking is disconnected. Never put secrets in commands.</label>
      <Button type="submit" disabled={busy || !approved || !commitSha || !state?.enabled || Boolean(current && ["starting", "ready"].includes(current.status))}>Start isolated preview</Button>
    </form>}
    {current && <div className="space-y-3 rounded-lg border p-3">
      <p>Preview: <strong>{current.status}</strong> · expires {new Date(current.expires_at).toLocaleString()}</p>
      <p className="break-all font-mono text-xs">Source: {current.commit_sha}</p>
      {current.error && <p role="alert">{current.error}</p>}
      <p>Browser checks: {current.browser_status ?? "not run"}{current.browser_checked_at ? ` (${new Date(current.browser_checked_at).toLocaleString()})` : ""}</p>
      {current.status === "ready" && <Button disabled={busy} onClick={() => void act(async () => {
        setUrl((await workspaceApi.link(runId, current.id)).url);
      })}>Generate private preview link</Button>}
      {url && <p><a className="underline" href={url} target="_blank" rel="noopener noreferrer">Open application preview in a separate tab</a><span className="block text-xs text-muted-foreground">Single-use link; access lasts at most five minutes and ends on logout, membership removal, source change or preview expiry.</span></p>}
      {canExecute && ["starting", "ready"].includes(current.status) && <Button variant="outline" disabled={busy} onClick={() => void act(async () => {
        await workspaceApi.stop(runId, current.id); setUrl("");
      })}>Stop preview and revoke access</Button>}
      {canExecute && current.status === "ready" && <div className="space-y-3 border-t pt-3">
        <Label htmlFor={`browser-path-${runId}`}>Browser verification path</Label>
        <Input id={`browser-path-${runId}`} value={path} onChange={(event) => setPath(event.target.value)} />
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={browserApproved} onChange={(event) => setBrowserApproved(event.target.checked)} />
          I approve isolated desktop/mobile browser checks and private screenshot storage. Screenshots may contain sensitive project content.</label>
        <Button disabled={busy || !browserApproved || current.browser_status === "running"} onClick={() => void act(async () => {
          const checked = await workspaceApi.verify(runId, current.id, path);
          setResult(checked.passed ? "Browser checks passed. Open Evidence for screenshots and the report." : "Browser checks failed. Open Evidence for recorded failures and screenshots.");
          setBrowserApproved(false);
        })}>Run browser verification</Button>
      </div>}
    </div>}
    {busy && <p role="status">Working in the isolated environment. Image pulls and dependency installation can take time.</p>}
    {result && <p role="status">{result}</p>}
  </section>;
}
