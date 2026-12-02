"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CircleX,
  Clock,
  Copy,
  FileDiff,
  FlaskConical,
  FolderKanban,
  GitBranch,
  GitPullRequest,
  GitPullRequestClosed,
  Hash,
  PackageCheck,
  Upload,
  UserRound,
  ListChecks,
  MessageSquareText,
  Sparkles,
  Terminal,
  Ticket,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { allRunEvents, api, type ChatProgress, type PullRequestFeedback, type Run } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RunDetailSkeleton } from "../../../components/page-skeletons";
import { RetryRunDialog } from "../../../components/retry-run-dialog";
import { Eyebrow, IconTile, isActiveRun, Page, RunBadge, runStatusLabel } from "../../../components/ui";
import { useWorkspace } from "../../../components/workspace-shell";

function SectionCard({
  title,
  icon: Icon,
  action,
  children,
  className,
}: {
  title: string;
  icon: LucideIcon;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Icon className="size-4 text-muted-foreground" aria-hidden="true" /> {title}
        </CardTitle>
        {action && <CardAction className="self-center">{action}</CardAction>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Callout({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border-l-2 border-brand-accent bg-muted/60 px-4 py-3">
      <p className="mb-1 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">{label}</p>
      <p className="text-sm leading-relaxed whitespace-pre-wrap text-pretty">{children}</p>
    </div>
  );
}

function DetailRow({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <dt className="flex shrink-0 items-center gap-2 text-muted-foreground">
        <Icon className="size-3.5" aria-hidden="true" /> {label}
      </dt>
      <dd className="min-w-0 truncate text-right font-medium">{children}</dd>
    </div>
  );
}

function isRecordData(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default function RunDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <RunDetail key={id} id={id} />;
}

function RunDetail({ id }: { id: string }) {
  const router = useRouter();
  const { refresh, user } = useWorkspace();
  const permissions = user.permissions;
  const [run, setRun] = useState<Run | null>(null);
  const [events, setEvents] = useState<ChatProgress[]>([]);
  const [timelineLoadedFor, setTimelineLoadedFor] = useState<string | null>(null);
  const [activityFilter, setActivityFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [reviewFeedback, setReviewFeedback] = useState<PullRequestFeedback[] | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [updateExistingPr, setUpdateExistingPr] = useState(false);
  const [ticketComment, setTicketComment] = useState("");
  const [ticketStatus, setTicketStatus] = useState("");
  const [ticketSyncBusy, setTicketSyncBusy] = useState(false);
  const announcedStatus = useRef<string | null>(null);
  const loadingRef = useRef(false);
  const eventCursor = useRef(0);
  const status = run?.status;

  // Tell screen reader users when the polled status moves on (not on the first load).
  useEffect(() => {
    if (!status) return;
    if (announcedStatus.current && announcedStatus.current !== status) {
      setAnnouncement(`Run status changed to ${runStatusLabel(status)}`);
    }
    announcedStatus.current = status;
  }, [status]);
  const load = useCallback(
    async (includeTimeline = true) => {
      if (loadingRef.current) return;
      loadingRef.current = true;
      try {
        const detail = await api.run(id);
        setRun(detail);
        if (includeTimeline) {
          const timeline = await allRunEvents(id);
          setEvents(timeline);
          eventCursor.current = timeline.at(-1)?.id ?? 0;
          setTimelineLoadedFor(id);
        }
        setError("");
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        loadingRef.current = false;
        setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (timelineLoadedFor !== id || !status || !isActiveRun(status)) return;
    const timer = window.setInterval(() => void load(false), 5000);
    return () => window.clearInterval(timer);
  }, [id, status, load, timelineLoadedFor]);

  useEffect(() => {
    if (timelineLoadedFor !== id || !status || !isActiveRun(status)) return;
    const controller = new AbortController();
    const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
    void (async () => {
      while (!controller.signal.aborted) {
        try {
          const complete = await api.streamRunEvents(
            id,
            eventCursor.current,
            (event) => {
              eventCursor.current = Math.max(eventCursor.current, event.id);
              setEvents((current) => (current.some((item) => item.id === event.id) ? current : [...current, event].sort((a, b) => a.id - b.id)));
            },
            controller.signal,
          );
          if (complete) {
            await load(false);
            return;
          }
        } catch (reason) {
          if (controller.signal.aborted) return;
          setError(reason instanceof Error ? `Live activity disconnected; reconnecting. ${reason.message}` : "Live activity disconnected; reconnecting.");
        }
        await wait(1500);
      }
    })();
    return () => controller.abort();
  }, [id, status, load, timelineLoadedFor]);

  async function act(action: "cancel" | "pr" | "push" | "close") {
    setBusy(true);
    setError("");
    try {
      if (action === "cancel") await api.cancelRun(id);
      else if (action === "push") await api.pushRun(id);
      else if (action === "close") await api.closePullRequest(id);
      else await api.raisePullRequest(id);
      await Promise.all([load(), refresh()]);
      toast.success(
        {
          cancel: "Run cancelled.",
          pr: "Pull request raised.",
          push: "Pushing the prepared fix to its feature branch.",
          close: "Pull request closed without merging.",
        }[action],
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function copyInstructions(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Test instructions copied.");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy to the clipboard.");
    }
  }

  async function copyRunId() {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(true);
      toast.success("Run ID copied.");
      window.setTimeout(() => setCopiedId(false), 2000);
    } catch {
      toast.error("Couldn't copy to the clipboard.");
    }
  }

  async function loadReviewFeedback() {
    setReviewLoading(true);
    setError("");
    try {
      const result = await api.pullRequestFeedback(id);
      setReviewFeedback(result.items);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setReviewLoading(false);
    }
  }

  async function startReviewFollowUp() {
    setBusy(true);
    setError("");
    try {
      const started = await (updateExistingPr ? api.followUpRun(id, true) : api.followUpRun(id));
      toast.success(`Follow-up fix started with ${started.review_feedback_count} review comments.`);
      router.push(`/runs/${started.run_id}`);
      void refresh().catch(() => toast.error("Run started, but the workspace could not be refreshed."));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function syncTicket() {
    setTicketSyncBusy(true);
    setError("");
    try {
      const result = await api.syncRunTicket(id, {
        ...(ticketComment.trim() ? { comment: ticketComment.trim() } : {}),
        ...(ticketStatus.trim() ? { status: ticketStatus.trim() } : {}),
      });
      setTicketComment("");
      setTicketStatus("");
      toast.success(`Approved update sent to ${result.provider === "jira" ? "Jira" : "Azure Boards"} ticket ${result.ticket_id}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setTicketSyncBusy(false);
    }
  }

  if (loading) return <RunDetailSkeleton />;

  if (!run) {
    return (
      <Page>
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>Run unavailable</AlertTitle>
          <AlertDescription>{error || "This run could not be found."}</AlertDescription>
        </Alert>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          Try again
        </Button>
        <Button asChild variant="ghost" size="sm" className="w-fit">
          <Link href="/runs">
            <ArrowLeft data-icon="inline-start" /> Back to fix runs
          </Link>
        </Button>
      </Page>
    );
  }

  const inProgress = isActiveRun(run.status);
  const isMine = run.requested_by_id === user.id;
  const canCancel = inProgress && (permissions.push_branch || isMine);
  const person = (email: string | null) => (email ? (email === user.email ? `${email} (you)` : email) : null);
  const requester = run.requested_by ? `${run.requested_by.name ?? run.requested_by.email}${isMine ? " (you)" : ""}` : null;
  const added = run.changed_files.reduce((sum, file) => sum + file.added, 0);
  const removed = run.changed_files.reduce((sum, file) => sum + file.removed, 0);
  const query = activityFilter.trim().toLowerCase();
  const visibleEvents = query ? events.filter((event) => `${event.step} ${event.level} ${event.message}`.toLowerCase().includes(query)) : events;
  const sandboxOutput = events.flatMap((event) => {
    if (event.step !== "sandbox_output" || !isRecordData(event.data)) return [];
    const data = event.data;
    const output = data.output;
    if (typeof output !== "string") return [];
    return [
      {
        id: event.id,
        name: typeof data.name === "string" ? data.name : "command",
        stream: data.stream === "stderr" ? "stderr" : "stdout",
        output,
        created_at: event.created_at,
      },
    ];
  });
  const liveFiles = new Map<string, { id: number; path: string; operation: string }>();
  for (const event of events) {
    if (event.step === "file_change" && isRecordData(event.data) && typeof event.data.path === "string" && typeof event.data.operation === "string") {
      liveFiles.set(event.data.path, { id: event.id, path: event.data.path, operation: event.data.operation });
    }
  }
  const liveFileChanges = [...liveFiles.values()].sort((a, b) => b.id - a.id);

  return (
    <Page>
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      <Button asChild variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground">
        <Link href="/runs">
          <ArrowLeft data-icon="inline-start" /> All fix runs
        </Link>
      </Button>

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <Eyebrow>
            {run.project_name} · {run.ticket.source === "user_request" ? "Direct request" : run.ticket.id}
          </Eyebrow>
          <h1 className="text-2xl font-semibold tracking-tight text-balance md:text-[28px]">{run.ticket.title}</h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            <RunBadge status={run.status} />
            {run.branch && (
              <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
                <GitBranch className="size-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">{run.branch}</span>
              </span>
            )}
            {run.ticket.url && (
              <a
                href={run.ticket.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
              >
                Open ticket <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </a>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {run.status === "failed" && permissions.start_fix && (
            <RetryRunDialog
              key={run.id}
              workTitle={run.ticket.title}
              isUserRequest={run.ticket.source === "user_request"}
              instructions={run.instructions}
              onRetry={async (instructions) => {
                const criteria = run.ticket.acceptance_criteria?.split("\n").filter((line) => line.trim()) ?? [];
                const started = await api.startRun(
                  run.ticket.source === "user_request" && run.ticket.request
                    ? {
                        project_id: run.project_id,
                        user_request: {
                          title: run.ticket.title,
                          description: run.ticket.request.description,
                          kind: run.ticket.request.kind,
                          ...(criteria.length ? { acceptance_criteria: criteria } : {}),
                        },
                        instructions,
                      }
                    : { project_id: run.project_id, ticket_id: run.ticket.id, instructions },
                );
                router.push(`/runs/${started.run_id}`);
                void refresh().catch(() => toast.error("Run started, but the workspace could not be refreshed."));
              }}
            />
          )}
          {canCancel && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" disabled={busy}>
                  Cancel run
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Cancel this run?</AlertDialogTitle>
                  <AlertDialogDescription>
                    The agent will stop working on {run.ticket.source === "user_request" ? run.ticket.title : run.ticket.id}. Any branch it already pushed stays
                    in place.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep running</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" onClick={() => void act("cancel")}>
                    Cancel run
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {run.chat_session_id && (
            <Button asChild variant="outline">
              <Link href={`/chat?c=${run.chat_session_id}`}>
                <MessageSquareText data-icon="inline-start" /> Open conversation
              </Link>
            </Button>
          )}
          {run.status === "prepared" &&
            permissions.push_branch &&
            (run.has_saved_fix ? (
              <Button disabled={busy} onClick={() => void act("push")}>
                {busy ? <Spinner data-icon="inline-start" /> : <Upload data-icon="inline-start" />} Push feature branch
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0}>
                    <Button disabled>
                      <Upload data-icon="inline-start" /> Push feature branch
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>The prepared fix was not saved — start the fix again.</TooltipContent>
              </Tooltip>
            ))}
          {run.status === "ready_for_test" &&
            (permissions.raise_pr ? (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button disabled={busy}>
                    {busy ? <Spinner data-icon="inline-start" /> : <GitPullRequest data-icon="inline-start" />} Raise pull request
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Raise this pull request?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This will create a pull request from {run.branch} into {run.base_branch}. Confirm after testing the branch.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Go back</AlertDialogCancel>
                    <AlertDialogAction onClick={() => void act("pr")}>Confirm and raise PR</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0}>
                    <Button disabled>
                      <GitPullRequest data-icon="inline-start" /> Raise pull request
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>Only a Super admin can raise pull requests</TooltipContent>
              </Tooltip>
            ))}
          {run.status === "pr_raised" && permissions.close_pr && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" disabled={busy}>
                  <GitPullRequestClosed data-icon="inline-start" /> Close pull request
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Close pull request{run.pr_number ? ` #${run.pr_number}` : ""} without merging?</AlertDialogTitle>
                  <AlertDialogDescription asChild>
                    <div className="space-y-2">
                      <p>This closes (abandons) the pull request for {run.ticket.id}. Nothing is merged.</p>
                      <p>
                        Only pull requests raised by SDLC Agent can be closed here. The feature branch{" "}
                        <code className="font-mono text-xs">{run.branch ?? "for this run"}</code> is kept — GitHub and Azure DevOps don&apos;t allow deleting
                        pull requests.
                      </p>
                    </div>
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep it open</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" onClick={() => void act("close")}>
                    Close pull request
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {run.pr_url && (
            <Button asChild>
              <a href={run.pr_url} target="_blank" rel="noreferrer">
                <GitPullRequest data-icon="inline-start" /> Open pull request
              </a>
            </Button>
          )}
        </div>
      </header>

      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
          <Button variant="outline" size="sm" className="mt-2 w-fit" onClick={() => void load()}>
            Refresh run
          </Button>
        </Alert>
      )}
      {run.pr_number !== null && run.pr_number !== undefined && (
        <SectionCard
          title={`Pull request review · #${run.pr_number}`}
          icon={GitPullRequest}
          action={
            <Button variant="outline" size="sm" onClick={() => void loadReviewFeedback()} disabled={reviewLoading}>
              {reviewLoading ? <Spinner data-icon="inline-start" /> : <Activity data-icon="inline-start" />}
              {reviewLoading ? "Loading" : "Load feedback"}
            </Button>
          }
        >
          {reviewFeedback === null ? (
            <p className="text-sm text-muted-foreground">Load review summaries and inline discussion from the connected source-control provider.</p>
          ) : reviewFeedback.length ? (
            <div className="space-y-3">
              {reviewFeedback.map((item, index) => (
                <div key={`${item.kind}-${item.created_at ?? index}-${index}`} className="rounded-lg border bg-muted/30 p-3">
                  <p className="mb-1 text-xs font-medium text-muted-foreground">
                    {item.kind === "review" ? "Review" : "Comment"}
                    {item.author ? ` · ${item.author}` : ""}
                    {item.path ? ` · ${item.path}${item.line ? `:${item.line}` : ""}` : ""}
                  </p>
                  <p className="whitespace-pre-wrap text-sm">{item.body}</p>
                </div>
              ))}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={updateExistingPr} disabled={!permissions.push_branch}
                  onChange={(event) => setUpdateExistingPr(event.target.checked)} />
                Update existing PR branch after verification
              </label>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button disabled={busy || !permissions.start_fix}>
                    <Sparkles data-icon="inline-start" /> Start follow-up fix
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Start a follow-up fix?</AlertDialogTitle>
                    <AlertDialogDescription>
                      The agent will start a new run using the {reviewFeedback.length} current review item(s) and this run&apos;s original request.
                      {updateExistingPr
                        ? " After independent checks, it will append a commit to the existing PR branch. A changed PR head or revoked push access stops publication. History is never rewritten."
                        : " This creates a separate feature branch; it does not reply to reviewers or update the pull request."}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Go back</AlertDialogCancel>
                    <AlertDialogAction onClick={() => void startReviewFollowUp()}>Confirm and start fix</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No review feedback was found.</p>
          )}
        </SectionCard>
      )}
      {run.ticket.source === "ticket" && permissions.push_branch && (
        <SectionCard title="Approved ticket update" icon={Ticket}>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Post a comment and/or transition this ticket. Nothing is sent until you confirm below.</p>
            <Textarea
              aria-label="Ticket comment"
              maxLength={8000}
              rows={3}
              placeholder="Optional comment for the connected ticket"
              value={ticketComment}
              onChange={(event) => setTicketComment(event.target.value)}
            />
            <Input
              aria-label="Ticket status transition"
              maxLength={100}
              placeholder={run.ticket.status ? `Optional status (current: ${run.ticket.status})` : "Optional status transition"}
              value={ticketStatus}
              onChange={(event) => setTicketStatus(event.target.value)}
            />
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" disabled={ticketSyncBusy || (!ticketComment.trim() && !ticketStatus.trim())}>
                  Review and sync ticket
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Send this approved ticket update?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {ticketComment.trim() ? "A comment will be posted. " : ""}
                    {ticketStatus.trim() ? `The ticket will be moved using the "${ticketStatus.trim()}" transition. ` : ""}
                    This is an external write and cannot be undone here.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Go back</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void syncTicket()}>Confirm external update</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </SectionCard>
      )}
      {run.status === "prepared" && (
        <div className="flex flex-col gap-4 rounded-xl border border-dashed border-warning/40 bg-warning-soft/40 p-4 sm:flex-row sm:items-center">
          <IconTile icon={PackageCheck} tone="warning" className="size-10" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-medium">
              {permissions.push_branch
                ? `Fix prepared${requester ? ` by ${requester}` : ""} and saved — not pushed yet.`
                : "Your fix is prepared and saved — it hasn't been pushed."}
            </p>
            <p className="text-sm text-muted-foreground">
              {permissions.push_branch
                ? "Review the summary, checks and changed files, then push the feature branch. The branch is created from the base branch and verified again."
                : "Share this run ID with a Solution developer or Super admin to push it."}
            </p>
          </div>
          {!permissions.push_branch && (
            <div className="flex min-w-0 items-center gap-1 rounded-lg border bg-card py-1 pr-1 pl-3 sm:max-w-sm">
              <code className="min-w-0 truncate font-mono text-sm font-semibold" title={run.id}>
                {run.id}
              </code>
              <Button variant="ghost" size="sm" className="shrink-0" onClick={() => void copyRunId()} aria-label="Copy run ID">
                {copiedId ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />} {copiedId ? "Copied" : "Copy"}
              </Button>
            </div>
          )}
        </div>
      )}
      {run.status === "failed" && run.error && (
        <Alert variant="destructive">
          <CircleX />
          <AlertTitle>The run failed</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap">{run.error}</AlertDescription>
        </Alert>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <SectionCard title="What the agent found" icon={Sparkles}>
            <div className="flex flex-col gap-4">
              <p className="text-[15px] leading-relaxed whitespace-pre-wrap text-pretty">
                {run.summary ?? (inProgress ? "The agent is still investigating. This page updates automatically." : "No summary was recorded.")}
              </p>
              {run.root_cause && <Callout label="Root cause">{run.root_cause}</Callout>}
              {run.ticket.acceptance_criteria && <Callout label="Acceptance criteria">{run.ticket.acceptance_criteria}</Callout>}
            </div>
          </SectionCard>

          <SectionCard
            title="Verification checks"
            icon={ListChecks}
            action={<span className="text-xs text-muted-foreground tabular-nums">{run.check_results.length} recorded</span>}
          >
            {run.check_results.length ? (
              <ul className="-mx-4 divide-y border-y">
                {run.check_results.map((check) => {
                  const tone = check.status === "passed" ? "success" : check.status === "failed" ? "danger" : "neutral";
                  const icon = check.status === "passed" ? CircleCheck : check.status === "failed" ? CircleX : CircleDot;
                  return (
                    <li key={check.name}>
                      <Collapsible>
                        <div className="flex items-center gap-3 px-4 py-3">
                          <IconTile icon={icon} tone={tone} className="size-8" />
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium capitalize">{check.name.replaceAll("_", " ")}</p>
                            {check.command && <p className="truncate font-mono text-xs text-muted-foreground">{check.command}</p>}
                          </div>
                          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                            {check.duration_seconds ? `${check.duration_seconds.toFixed(1)}s` : check.status}
                          </span>
                          {check.output && (
                            <CollapsibleTrigger asChild>
                              <Button variant="ghost" size="xs" className="group/trigger shrink-0">
                                Output <ChevronDown className="transition-transform group-data-[state=open]/trigger:rotate-180" data-icon="inline-end" />
                              </Button>
                            </CollapsibleTrigger>
                          )}
                        </div>
                        {check.output && (
                          <CollapsibleContent>
                            <pre className="mx-4 mb-3 max-h-80 overflow-auto rounded-lg bg-[#17191a] p-3 font-mono text-xs leading-relaxed text-[#d3dfe1]">
                              {check.output}
                            </pre>
                          </CollapsibleContent>
                        )}
                      </Collapsible>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Checks appear here as the run progresses.</p>
            )}
          </SectionCard>

          {run.changed_files.length > 0 && (
            <SectionCard
              title="Changed files"
              icon={FileDiff}
              action={
                <span className="font-mono text-xs tabular-nums">
                  <span className="text-success">+{added}</span> <span className="text-destructive">−{removed}</span>
                </span>
              }
            >
              <ul className="-mx-4 divide-y border-y">
                {run.changed_files.map((file) => (
                  <li key={file.path} className="flex items-center justify-between gap-3 px-4 py-2">
                    <span className="min-w-0 truncate font-mono text-xs" title={file.path}>
                      {file.path}
                    </span>
                    <span className="shrink-0 font-mono text-xs tabular-nums">
                      <span className="text-success">+{file.added}</span> <span className="text-destructive">−{file.removed}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}

          {run.test_instructions && (
            <SectionCard title="Test the branch" icon={FlaskConical}>
              <div className="relative">
                <pre className="max-h-96 overflow-auto rounded-lg bg-[#17191a] p-4 pr-12 font-mono text-xs leading-relaxed whitespace-pre-wrap text-[#d3dfe1]">
                  {run.test_instructions}
                </pre>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="absolute top-2 right-2 text-white/70 hover:bg-white/10 hover:text-white"
                      aria-label="Copy test instructions"
                      onClick={() => void copyInstructions(run.test_instructions ?? "")}
                    >
                      {copied ? <Check /> : <Copy />}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{copied ? "Copied" : "Copy"}</TooltipContent>
                </Tooltip>
              </div>
            </SectionCard>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <SectionCard title="Run details" icon={Ticket}>
            <dl className="divide-y text-sm">
              <DetailRow icon={Hash} label="Run ID">
                <button
                  type="button"
                  onClick={() => void copyRunId()}
                  className="inline-flex max-w-full items-center gap-1.5 font-mono text-xs transition-colors hover:text-muted-foreground"
                  title="Copy run ID"
                >
                  <span className="truncate">{run.id.slice(0, 8)}…</span>
                  {copiedId ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : <Copy className="size-3.5 shrink-0" aria-hidden="true" />}
                  <span className="sr-only">Copy run ID</span>
                </button>
              </DetailRow>
              <DetailRow icon={FolderKanban} label="Project">
                {run.project_name}
              </DetailRow>
              <DetailRow icon={UserRound} label="Requested by">
                <span title={run.requested_by?.email}>{requester ?? "Unknown"}</span>
              </DetailRow>
              {run.model_id && (
                <DetailRow icon={Sparkles} label="Model">
                  <code className="font-mono text-xs" title={run.model_id}>
                    {run.model_id}
                  </code>
                </DetailRow>
              )}
              {run.pushed_by_email && (
                <DetailRow icon={Upload} label="Pushed by">
                  {person(run.pushed_by_email)}
                </DetailRow>
              )}
              {run.pr_raised_by_email && (
                <DetailRow icon={GitPullRequest} label="PR raised by">
                  {person(run.pr_raised_by_email)}
                </DetailRow>
              )}
              {run.pr_closed_by_email && (
                <DetailRow icon={GitPullRequestClosed} label="PR closed by">
                  {person(run.pr_closed_by_email)}
                </DetailRow>
              )}
              <DetailRow icon={GitBranch} label="Base branch">
                <code className="font-mono text-xs">{run.base_branch}</code>
              </DetailRow>
              <DetailRow icon={GitBranch} label="Fix branch">
                <code className="font-mono text-xs">{run.branch ?? "Not created yet"}</code>
              </DetailRow>
              <DetailRow icon={Clock} label="Started">
                {run.started_at ? new Date(run.started_at).toLocaleString() : "Queued"}
              </DetailRow>
              {run.finished_at && (
                <DetailRow icon={Clock} label="Finished">
                  {new Date(run.finished_at).toLocaleString()}
                </DetailRow>
              )}
              <DetailRow icon={Hash} label="Attempts">
                <span className="tabular-nums">{run.attempts}</span>
              </DetailRow>
              <DetailRow icon={Zap} label="Tokens used">
                <span className="tabular-nums">{(run.usage.input_tokens + run.usage.output_tokens).toLocaleString()}</span>
              </DetailRow>
            </dl>
          </SectionCard>

          <SectionCard
            title="Sandbox output"
            icon={Terminal}
            action={<Badge variant={isActiveRun(run.status) ? "secondary" : "outline"}>{isActiveRun(run.status) ? "Live" : "Captured"}</Badge>}
          >
            {sandboxOutput.length ? (
              <div
                role="log"
                aria-label="Live sandbox output"
                aria-live="off"
                className="max-h-80 space-y-3 overflow-auto rounded-lg bg-muted/50 p-3 font-mono text-xs"
              >
                {sandboxOutput.slice(-80).map((entry) => (
                  <div key={entry.id}>
                    <p className={cn("mb-1 text-[10px] uppercase tracking-wide", entry.stream === "stderr" ? "text-destructive" : "text-muted-foreground")}>
                      {entry.name} · {entry.stream} · {new Date(entry.created_at).toLocaleTimeString()}
                    </p>
                    <pre className="whitespace-pre-wrap break-words text-foreground">{entry.output}</pre>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {isActiveRun(run.status) ? "Sandbox output will stream here as commands run." : "No sandbox output was recorded for this run."}
              </p>
            )}
          </SectionCard>

          <SectionCard
            title="Live file changes"
            icon={FileDiff}
            action={<span className="text-xs text-muted-foreground tabular-nums">{liveFileChanges.length} files</span>}
          >
            {liveFileChanges.length ? (
              <ul className="space-y-2">
                {liveFileChanges.map((file) => (
                  <li key={file.path} className="flex min-w-0 items-center justify-between gap-3">
                    <code className="truncate text-xs">{file.path}</code>
                    <Badge variant={file.operation === "deleted" ? "destructive" : "secondary"}>{file.operation}</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                {isActiveRun(run.status) ? "Files will appear here as the agent creates, edits or deletes them." : "No live file changes were recorded."}
              </p>
            )}
          </SectionCard>

          <SectionCard title="Activity" icon={Activity}>
            {events.length ? (
              <div className="space-y-4">
                <Input
                  aria-label="Filter activity"
                  placeholder="Filter activity"
                  value={activityFilter}
                  onChange={(event) => setActivityFilter(event.target.value)}
                />
                {visibleEvents.length ? (
                  <ol className="relative ml-1.5 border-l pl-5">
                    {visibleEvents.map((event) => {
                      const isError = event.level === "error";
                      return (
                        <li key={event.id} className="relative pb-5 last:pb-0">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "absolute top-1.5 -left-[25px] size-2.5 rounded-full ring-4 ring-card",
                              isError ? "bg-destructive" : "bg-brand-accent",
                            )}
                          />
                          <p className={cn("text-sm font-medium capitalize", isError && "text-destructive")}>{event.step.replaceAll("_", " ")}</p>
                          <p className={cn("mt-0.5 text-sm text-pretty text-muted-foreground", isError && "text-destructive")}>{event.message}</p>
                          <time dateTime={event.created_at} className="mt-1 block text-xs text-muted-foreground tabular-nums">
                            {new Date(event.created_at).toLocaleTimeString()}
                          </time>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="text-sm text-muted-foreground">No activity matches your filter.</p>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No activity recorded yet.</p>
            )}
          </SectionCard>
        </div>
      </div>
    </Page>
  );
}
