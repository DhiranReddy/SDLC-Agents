"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, GitPullRequest } from "lucide-react";
import { api, type ChatPullRequestApproval } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export function PullRequestCard({ approval, canCreate, disabled = false }: {
  approval: ChatPullRequestApproval;
  canCreate: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prUrl, setPrUrl] = useState<string | null>(null);

  async function create() {
    if (!canCreate || disabled || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.raisePullRequest(approval.run_id);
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
      <p className="text-sm font-medium">How would you like to raise this pull request?</p>
      <p className="text-sm text-muted-foreground"><code>{approval.branch}</code> into <code>{approval.base_branch}</code>. Review and test the branch first. Team review and publishing checks still apply; nothing is merged.</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm"><Link href={`/runs/${approval.run_id}`}>Review manually <ArrowUpRight /></Link></Button>
        {prUrl ? (
          <Button asChild size="sm"><a href={prUrl} target="_blank" rel="noreferrer">View pull request <ArrowUpRight /></a></Button>
        ) : canCreate ? (
          <Button size="sm" disabled={disabled || busy} onClick={() => setOpen(true)}><GitPullRequest /> Create PR for me</Button>
        ) : <p className="text-sm text-muted-foreground">Only a Super admin can create the pull request.</p>}
      </div>
      {prUrl && <p role="status" className="text-sm">Pull request is ready. Nothing was merged.</p>}
      <AlertDialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Let SDLC Agent raise this pull request?</AlertDialogTitle>
            <AlertDialogDescription>
              Confirm that you reviewed and tested {approval.branch}. SDLC Agent will create a pull request into {approval.base_branch} using your Super admin permission, without merging it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Go back</AlertDialogCancel>
            <AlertDialogAction disabled={disabled || busy || !canCreate} onClick={(event) => { event.preventDefault(); void create(); }}>
              {busy ? "Creating PR..." : "Confirm and raise PR"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
