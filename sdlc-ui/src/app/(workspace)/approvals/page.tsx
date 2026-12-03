"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Check, CircleAlert, ExternalLink, RefreshCw, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, type TicketAutomationProposal } from "@/lib/api";
import { EmptyBlock, Page, PageHeader, StatusBadge } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";

type InboxFilter = "pending" | "approving" | "started" | "rejected" | "stale" | "all";

const filters: Array<{ value: InboxFilter; label: string }> = [
  { value: "pending", label: "Needs review" },
  { value: "approving", label: "Starting" },
  { value: "started", label: "Started" },
  { value: "stale", label: "Stale" },
  { value: "rejected", label: "Rejected" },
  { value: "all", label: "All proposals" },
];

export default function ApprovalsPage() {
  const { user } = useWorkspace();
  const router = useRouter();
  const [filter, setFilter] = useState<InboxFilter>("pending");
  const [items, setItems] = useState<TicketAutomationProposal[]>([]);
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [approvalConfirmation, setApprovalConfirmation] = useState<TicketAutomationProposal | null>(null);

  const load = useCallback(async (clearError = true) => {
    setLoading(true);
    if (clearError) setError("");
    try {
      const result = await api.ticketAutomationProposals(filter === "all" ? undefined : filter);
      setItems(result.items);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => { void load(); }, [load]);

  async function decide(proposal: TicketAutomationProposal, decision: "approve" | "reject") {
    if (decision === "approve") {
      setApprovalConfirmation(proposal);
      return;
    }
    setBusy(proposal.id);
    setError("");
    try {
      await api.rejectTicketAutomationProposal(proposal.id);
      toast.success("Proposal rejected.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      await load(false);
    } finally {
      setBusy("");
    }
  }

  async function confirmApproval() {
    if (!approvalConfirmation) return;
    const proposal = approvalConfirmation;
    setBusy(proposal.id);
    setError("");
    try {
      const run = await api.approveTicketAutomationProposal(proposal.id);
      setApprovalConfirmation(null);
      toast.success("Approval accepted. The normal fix run has started.");
      await load();
      router.push(`/runs/${run.run_id}`);
    } catch (reason) {
      setApprovalConfirmation(null);
      setError(reason instanceof Error ? reason.message : String(reason));
      await load(false);
    } finally {
      setBusy("");
    }
  }

  return (
    <Page>
      <PageHeader
        eyebrow="Human approval gate"
        title="Ticket proposals"
        description="Ticket events never start model work. Review the captured ticket content; approving re-fetches it and requires a fresh review if anything changed."
        actions={
          <div className="flex items-center gap-2">
            <Select value={filter} onValueChange={(value) => setFilter(value as InboxFilter)}>
              <SelectTrigger aria-label="Filter proposals" className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>{filters.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw /> Refresh</Button>
          </div>
        }
      />
      {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
      {!user.permissions.start_fix && (
        <Alert><ShieldCheck /><AlertDescription>Your current role cannot approve or reject fixes. Project start-role policy is checked again by the API.</AlertDescription></Alert>
      )}
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">Loading proposals…</p>
      ) : items.length ? (
        <div className="grid gap-4">
          {items.map((proposal) => <ProposalCard key={proposal.id} proposal={proposal} busy={busy === proposal.id} canDecide={user.permissions.start_fix} onDecision={decide} />)}
        </div>
      ) : (
        <EmptyBlock icon={ShieldCheck} title={filter === "pending" ? "No proposals need review" : "No proposals found"}>
          Configure a project trigger label and add that label to an issue or work item. Proposal events are deduplicated and require a human decision.
        </EmptyBlock>
      )}
      <Dialog open={Boolean(approvalConfirmation)} onOpenChange={(open) => {
        if (!busy) setApprovalConfirmation(open ? approvalConfirmation : null);
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Start a fix for {approvalConfirmation?.ticket_snapshot.title || approvalConfirmation?.external_id}?</DialogTitle>
            <DialogDescription>
              This explicit approval starts the normal fix workflow. The ticket is re-read before any run is created; if its content changed, this proposal will be marked stale and must be reviewed again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => setApprovalConfirmation(null)}>Cancel</Button>
            <Button type="button" disabled={Boolean(busy)} onClick={() => void confirmApproval()}>
              <Check data-icon="inline-start" /> {busy ? "Starting…" : "Confirm approval and start fix"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function ProposalCard({
  proposal,
  busy,
  canDecide,
  onDecision,
}: {
  proposal: TicketAutomationProposal;
  busy: boolean;
  canDecide: boolean;
  onDecision: (proposal: TicketAutomationProposal, decision: "approve" | "reject") => Promise<void>;
}) {
  const ticket = proposal.ticket_snapshot;
  const pending = proposal.status === "pending";
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle>{ticket.title || proposal.external_id}</CardTitle>
            <CardDescription className="mt-1">
              {proposal.project_name} · {proposal.provider === "jira" ? "Jira" : "Azure Boards"} · {proposal.external_id}
            </CardDescription>
          </div>
          <StatusBadge tone={proposal.status === "pending" ? "warning" : proposal.status === "started" ? "success" : "neutral"}>
            {proposal.status.replaceAll("_", " ")}
          </StatusBadge>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Trigger label: <strong className="font-medium text-foreground">{proposal.trigger_label}</strong></span>
          <span aria-hidden="true">·</span>
          <span>Captured {new Date(proposal.created_at).toLocaleString()}</span>
          {ticket.url && <a className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline" href={ticket.url} target="_blank" rel="noreferrer">Open ticket <ExternalLink className="size-3" /></a>}
        </div>
        <div className="grid gap-3 rounded-lg border bg-muted/30 p-4 text-sm">
          <div className="flex flex-wrap gap-2">
            {ticket.type && <StatusBadge>{ticket.type}</StatusBadge>}
            {ticket.status && <StatusBadge>{ticket.status}</StatusBadge>}
            {ticket.priority && <StatusBadge>Priority {ticket.priority}</StatusBadge>}
            {ticket.labels.map((label) => <StatusBadge key={label}>{label}</StatusBadge>)}
          </div>
          <TextBlock label="Description" value={ticket.description} />
          <TextBlock label="Acceptance criteria" value={ticket.acceptance_criteria} />
          <TextBlock label="Steps to reproduce" value={ticket.steps_to_reproduce} />
          {ticket.comments.length > 0 && (
            <div className="grid gap-1">
              <strong className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Latest comments</strong>
              {ticket.comments.slice(-5).map((comment, index) => (
                <p key={`${comment.created_at}-${index}`} className="whitespace-pre-wrap">{comment.author ? `${comment.author}: ` : ""}{comment.body}</p>
              ))}
            </div>
          )}
        </div>
        <p className="text-xs text-muted-foreground">Reviewed snapshot {proposal.content_hash.slice(0, 12)}… Approval re-reads this ticket; changed content makes the proposal stale and creates a new proposal when the trigger still matches.</p>
        {proposal.run_id && <Button asChild variant="outline" className="w-fit"><Link href={`/runs/${proposal.run_id}`}>View fix run</Link></Button>}
        {pending && canDecide && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => void onDecision(proposal, "reject")}><X data-icon="inline-start" /> Reject</Button>
            <Button disabled={busy} onClick={() => void onDecision(proposal, "approve")}><Check data-icon="inline-start" /> {busy ? "Starting…" : "Approve and start fix"}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TextBlock({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="grid gap-1">
      <strong className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</strong>
      <p className="whitespace-pre-wrap">{value?.trim() || "None provided."}</p>
    </div>
  );
}
