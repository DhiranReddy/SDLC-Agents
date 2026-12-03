"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type RecoveryEvent, type RecoveryRun } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Page, PageHeader, RunBadge } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";

export default function RecoveryPage() {
  const { user, refresh } = useWorkspace();
  const [runs, setRuns] = useState<RecoveryRun[]>([]);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [history, setHistory] = useState<Record<string, RecoveryEvent[]>>({});
  const request = useRef(0);
  const allowed = user.role === "super_admin";
  const load = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    try {
      const result = await api.recoveryRuns(offset);
      if (current === request.current) { setRuns(result.items); setError(""); }
    } catch (reason) {
      if (current === request.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally { if (current === request.current) setLoading(false); }
  }, [offset]);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  async function showHistory(id: string) {
    setBusy(id);
    setError("");
    try { const result = await api.recoveryHistory(id); setHistory((previous) => ({ ...previous, [id]: result.items })); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(null); }
  }

  async function stop(run: RecoveryRun) {
    setBusy(run.id);
    setError("");
    try {
      await api.stopAbandonedRun(run.id, run.status);
      setHistory((previous) => { const next = { ...previous }; delete next[run.id]; return next; });
      await Promise.all([load(), refresh()]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(null); }
  }

  return (
    <Page>
      <PageHeader eyebrow="Operations" title="Worker recovery" description="Inspect failed work, job attempts and expired leases. Recovery never replays a fix job or performs a remote write." />
      {!allowed ? <Alert><AlertDescription>Only Super admins can manage worker recovery.</AlertDescription></Alert> : (
        <div className="space-y-4">
          <Alert><AlertDescription>A stopped worker may already have pushed a branch. Inspect the repository before approving a new retry. A remote push already in flight cannot be recalled.</AlertDescription></Alert>
          <Button variant="outline" disabled={loading || busy !== null} onClick={() => void load()}>{loading ? "Refreshing" : "Refresh recovery status"}</Button>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          {!loading && runs.length === 0 && <p className="text-sm text-muted-foreground">No active, failed or cancelled runs on this page.</p>}
          {runs.map((run) => (
            <Card key={run.id}>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center justify-between gap-2">
                  <Link href={`/runs/${run.id}`} className="hover:underline">{run.title}</Link><RunBadge status={run.status} />
                </CardTitle>
                <p className="text-sm text-muted-foreground">{run.project_name} · {run.id}</p>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Badge variant="secondary">{run.job_status ? `Job ${run.job_id}: ${run.job_status}` : "No retained job"}</Badge>
                  <Badge variant="outline">Attempts: {run.attempts ?? 0}</Badge>
                  {run.stale && <Badge variant="outline">Run heartbeat expired</Badge>}
                  {run.has_live_job && <Badge variant="secondary">Queued or live job: recovery blocked</Badge>}
                </div>
                <p className="text-xs text-muted-foreground">Last progress: {new Date(run.last_progress_at).toLocaleString()}</p>
                {(run.error || run.last_error) && <pre className="max-h-40 overflow-auto rounded bg-muted p-3 text-xs whitespace-pre-wrap">{run.error ?? run.last_error}</pre>}
                {run.branch && <p className="break-all font-mono text-xs">Branch: {run.branch}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline"><Link href={`/runs/${run.id}`}>Open run and retry options</Link></Button>
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void showHistory(run.id)}>Load job history</Button>
                  {run.can_stop && (
                    <AlertDialog>
                      <AlertDialogTrigger asChild><Button size="sm" variant="destructive" disabled={busy !== null}>Stop abandoned run</Button></AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Stop this abandoned run?</AlertDialogTitle>
                          <AlertDialogDescription>This invalidates expired worker leases and marks the run failed. It does not rerun work, undo a push or delete a remote branch. Check the repository before approving a separate retry.</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter><AlertDialogCancel>Go back</AlertDialogCancel><AlertDialogAction onClick={() => void stop(run)}>Confirm stop</AlertDialogAction></AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                </div>
                {history[run.id] && (
                  <ol className="space-y-2 border-t pt-3 text-xs" aria-label={`Job history for ${run.title}`}>
                    {history[run.id].length === 0 && <li>No retained job history. Older jobs predate this feature.</li>}
                    {history[run.id].map((event) => <li key={`${event.job_id}-${event.id}`}><strong>{event.event.replaceAll("_", " ")}</strong> · {new Date(event.created_at).toLocaleString()}<p className="whitespace-pre-wrap text-muted-foreground">{event.message}</p></li>)}
                  </ol>
                )}
              </CardContent>
            </Card>
          ))}
          <div className="flex gap-2">
            <Button variant="outline" disabled={loading || busy !== null || offset === 0} onClick={() => setOffset((value) => Math.max(0, value - 25))}>Previous</Button>
            <Button variant="outline" disabled={loading || busy !== null || runs.length < 25} onClick={() => setOffset((value) => value + 25)}>Next</Button>
          </div>
        </div>
      )}
    </Page>
  );
}
