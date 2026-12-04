"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, GitBranch } from "lucide-react";
import { api, type ChatPushApproval, type Run } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RunDiffReview } from "../run-review";

export function PushRunCard({ approval, canPush, disabled = false, onQueued }: {
  approval: ChatPushApproval;
  canPush: boolean;
  disabled?: boolean;
  onQueued?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [diffReady, setDiffReady] = useState(false);
  const [queued, setQueued] = useState(false);

  async function review() {
    if (!canPush || disabled || busy || loading) return;
    setOpen(true);
    setLoading(true);
    setError("");
    setRun(null);
    setDiffReady(false);
    try {
      const current = await api.run(approval.run_id);
      if (current.status !== "prepared" || !current.has_saved_fix || current.review_revision !== approval.revision) {
        throw new Error("The run changed or is no longer prepared. View the run, then request a new push card for its current revision.");
      }
      setRun(current);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }

  async function push() {
    if (!canPush || disabled || busy || !run || !diffReady) return;
    setBusy(true);
    setError("");
    try {
      await api.pushRun(approval.run_id, { approved: true, revision: approval.revision });
      setQueued(true);
      setOpen(false);
      onQueued?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Feature branch push approval" className="mt-3 space-y-3 rounded-xl border bg-card p-4">
      <p className="text-sm font-medium">Review and push the saved fix</p>
      <p className="text-sm text-muted-foreground">Approve this exact saved revision and push a dedicated branch from <code>{approval.base_branch}</code>. The AI will not run again. No PR is created or merged.</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm"><Link href={`/runs/${approval.run_id}`}>View fix run <ArrowUpRight /></Link></Button>
        {!queued && (canPush ? (
          <Button size="sm" disabled={disabled || busy || loading} onClick={() => void review()}><GitBranch /> Review and push</Button>
        ) : <p className="text-sm text-muted-foreground">Only a Solution developer or Super admin can approve and push.</p>)}
      </div>
      {queued && <p role="status" className="text-sm">Approval recorded and feature-branch push queued. Follow the run for completion; a PR still needs separate review and confirmation.</p>}
      <AlertDialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
        <AlertDialogContent size="wide" className="grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
          <AlertDialogHeader>
            <AlertDialogTitle>Approve this revision and push its feature branch?</AlertDialogTitle>
            <AlertDialogDescription>Review the saved changes and checks below. Confirmation records your review and queues this exact revision together. It does not raise a PR or change the base branch.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain">
            {loading && <p role="status">Loading saved revision...</p>}
            {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
            {run && <div className="space-y-4">
              <p className="text-sm whitespace-pre-wrap">{run.summary}</p>
              <code className="break-all text-xs">Revision: {approval.revision}</code>
              <ul className="space-y-1 text-sm" aria-label="Saved verification checks">
                {run.check_results.map((check) => <li key={check.name}>{check.name}: {check.status}</li>)}
              </ul>
              <RunDiffReview dialog runId={approval.run_id} onLoad={(result) => setDiffReady(Boolean(
                result?.available && result.diff && !result.diff.truncated && result.diff.files.length &&
                result.diff.files.every((file) => !file.binary),
              ))} />
              {!diffReady && <p className="text-sm text-muted-foreground">Load and review the complete text diff before confirming. Unavailable, truncated or binary diffs cannot be approved here.</p>}
            </div>}
          </div>
          <AlertDialogFooter className="shrink-0">
            <AlertDialogCancel disabled={busy}>Go back</AlertDialogCancel>
            <AlertDialogAction disabled={disabled || busy || loading || !canPush || !run || !diffReady} onClick={(event) => { event.preventDefault(); void push(); }}>
              {busy ? "Queueing push..." : "Confirm approval and push"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
