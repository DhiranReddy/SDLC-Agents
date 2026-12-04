"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, GitPullRequest } from "lucide-react";
import { api, type ChatPullRequestApproval, type Run } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RunDiffReview } from "../run-review";

export function PullRequestCard({ approval, canCreate, disabled = false }: {
  approval: ChatPullRequestApproval;
  canCreate: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prUrl, setPrUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [diffReady, setDiffReady] = useState(false);
  const canConfirm = !approval.revision || Boolean(run && diffReady);

  async function review() {
    if (!canCreate || disabled || busy || loading) return;
    setOpen(true);
    setError("");
    setRun(null);
    setDiffReady(false);
    if (!approval.revision) return;
    setLoading(true);
    try {
      const current = await api.run(approval.run_id);
      if (current.status !== "ready_for_test" || current.review_revision !== approval.revision ||
        current.branch !== approval.branch || current.base_branch !== approval.base_branch) {
        throw new Error("The published run changed. View the run and request new PR choices before confirming.");
      }
      setRun(current);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }

  async function create() {
    if (!canCreate || disabled || busy || !canConfirm) return;
    setBusy(true);
    setError("");
    try {
      const result = approval.revision
        ? await api.raisePullRequest(approval.run_id, { approved: true, revision: approval.revision, branch: approval.branch })
        : await api.raisePullRequest(approval.run_id);
      setPrUrl(result.pr_url);
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Pull request approval" className="mt-3 space-y-3 rounded-xl border bg-card p-4">
      <p className="text-sm font-medium">Feature branch pushed. Ready for PR review.</p>
      <p className="text-sm text-muted-foreground"><code>{approval.branch}</code> into <code>{approval.base_branch}</code>. Review and test the branch first. Create the PR manually in your source-control provider, or ask SDLC Agent to create it after confirmation. Nothing is merged.</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm"><Link href={`/runs/${approval.run_id}`}>{approval.manual_url ? "View fix run" : "Review manually"} <ArrowUpRight /></Link></Button>
        {!prUrl && canCreate && approval.manual_url && (disabled
          ? <Button variant="outline" size="sm" disabled>Create PR <ArrowUpRight /></Button>
          : <Button asChild variant="outline" size="sm"><a href={approval.manual_url} target="_blank" rel="noopener noreferrer">Create PR <ArrowUpRight /></a></Button>)}
        {prUrl ? (
          <Button asChild size="sm"><a href={prUrl} target="_blank" rel="noreferrer">View pull request <ArrowUpRight /></a></Button>
        ) : canCreate ? (
          <Button size="sm" disabled={disabled || busy || loading} onClick={() => void review()}><GitPullRequest /> Create PR for me</Button>
        ) : <p className="text-sm text-muted-foreground">Only a Super admin can create the pull request.</p>}
      </div>
      {prUrl && <p role="status" className="text-sm">Pull request is ready. Nothing was merged.</p>}
      <AlertDialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
        <AlertDialogContent size="wide" className="grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
          <AlertDialogHeader>
            <AlertDialogTitle>Let SDLC Agent raise this pull request?</AlertDialogTitle>
            <AlertDialogDescription>
              Confirm that you reviewed and tested {approval.branch}. SDLC Agent will create a pull request into {approval.base_branch} using your Super admin permission, without merging it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain">
            {loading && <p role="status">Loading published revision...</p>}
            {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
            {run && <div className="space-y-4">
              <p className="text-sm whitespace-pre-wrap">{run.summary}</p>
              <code className="break-all text-xs">Revision: {approval.revision}</code>
              <ul className="space-y-1 text-sm" aria-label="Published verification checks">
                {run.check_results.map((check) => <li key={check.name}>{check.name}: {check.status}</li>)}
              </ul>
              <RunDiffReview dialog runId={approval.run_id} onLoad={(result) => setDiffReady(Boolean(
                result?.available && result.diff && !result.diff.truncated && result.diff.files.length &&
                result.diff.files.every((file) => !file.binary),
              ))} />
              {!diffReady && <p className="text-sm text-muted-foreground">Load and review the complete text diff before confirming this published revision.</p>}
            </div>}
          </div>
          <AlertDialogFooter className="shrink-0">
            <AlertDialogCancel disabled={busy}>Go back</AlertDialogCancel>
            <AlertDialogAction disabled={disabled || busy || loading || !canCreate || !canConfirm} onClick={(event) => { event.preventDefault(); void create(); }}>
              {busy ? "Creating PR..." : "Confirm and raise PR"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
