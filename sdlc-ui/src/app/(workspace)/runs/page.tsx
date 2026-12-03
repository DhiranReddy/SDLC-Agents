"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, MessageSquareText, Search, SearchX, Ticket, Workflow } from "lucide-react";
import type { Run } from "@/lib/api";
import { shortAge } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyBlock, IconTile, isActiveRun, Page, PageHeader, RunBadge, runTone } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";

type Filter = "all" | "active" | "attention" | "review" | "changes_requested" | "approved" | "needs_input" | "prepared" | "ready_for_test" | "done" | "failed";

const filters: Array<{ id: Filter; label: string; match: (run: Run) => boolean }> = [
  { id: "all", label: "All", match: () => true },
  { id: "active", label: "In progress", match: (run) => isActiveRun(run.status) },
  { id: "attention", label: "Waiting on you", match: (run) => ["needs_input", "prepared", "ready_for_test"].includes(run.status) },
  { id: "review", label: "Team review", match: (run) => run.status === "prepared" || run.status === "ready_for_test" },
  { id: "changes_requested", label: "Changes requested", match: (run) => run.review_status === "changes_requested" },
  { id: "approved", label: "Approved", match: (run) => run.review_status === "approved" },
  { id: "needs_input", label: "Needs input", match: (run) => run.status === "needs_input" },
  { id: "prepared", label: "Prepared changes", match: (run) => run.status === "prepared" },
  { id: "ready_for_test", label: "Ready to test", match: (run) => run.status === "ready_for_test" },
  { id: "done", label: "PR raised", match: (run) => run.status === "pr_raised" || run.status === "merged" },
  { id: "failed", label: "Failed", match: (run) => run.status === "failed" },
];

export default function RunsPage() {
  const { user, runs } = useWorkspace();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("status");
    if (filters.some((item) => item.id === requested)) setFilter(requested as Filter);
  }, []);

  function choose(next: Filter) {
    setFilter(next);
    window.history.replaceState(null, "", next === "all" ? "/runs" : `/runs?status=${next}`);
  }

  const visible = useMemo(() => {
    const match = filters.find((item) => item.id === filter)?.match ?? (() => true);
    const needle = query.trim().toLowerCase();
    return runs.filter((run) => match(run) && (!needle || `${run.id} ${run.ticket.id} ${run.ticket.title} ${run.project_name} ${run.branch ?? ""} ${run.requested_by?.name ?? ""} ${run.requested_by?.email ?? ""}`.toLowerCase().includes(needle)));
  }, [runs, filter, query]);

  return (
    <Page>
      <PageHeader
        eyebrow="The work in motion"
        title="Work runs"
        description="Follow each bug fix, feature or enhancement from investigation to a branch that's ready for your review."
        actions={<Button asChild><Link href="/chat"><MessageSquareText data-icon="inline-start" /> Start from chat</Link></Button>}
      />

      {runs.length === 0 ? (
        <EmptyBlock icon={Workflow} title="No work runs yet" className="py-16" action={<Button asChild><Link href="/chat">Open agent chat <ArrowRight data-icon="inline-end" /></Link></Button>}>
          Describe a bug, feature or enhancement in chat. You can also provide a ticket ID if you want to use an existing work item.
        </EmptyBlock>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <Tabs value={filter} onValueChange={(value) => choose(value as Filter)} className="min-w-0">
              <div className="-mx-1 overflow-x-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <TabsList aria-label="Filter runs" className="h-9">
                  {filters.map((item) => {
                    const count = runs.filter(item.match).length;
                    if (item.id !== "all" && count === 0 && filter !== item.id) return null;
                    return (
                      <TabsTrigger key={item.id} value={item.id} className="flex-none px-2.5">
                        {item.label}
                        <span className="rounded-full bg-foreground/5 px-1.5 text-[11px] text-muted-foreground tabular-nums">{count}</span>
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
              </div>
            </Tabs>
            <InputGroup className="h-9 bg-card xl:max-w-72">
              <InputGroupAddon><Search /></InputGroupAddon>
              <InputGroupInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search request, project, branch, person or run ID" aria-label="Search runs" />
            </InputGroup>
          </div>

          {visible.length === 0 ? (
            <EmptyBlock icon={SearchX} title="No runs match this filter">Try another status or clear your search.</EmptyBlock>
          ) : (
            <Card className="gap-0 py-0">
              <ul className="divide-y">
                {visible.map((run) => (
                  <li key={run.id}>
                    <Link href={`/runs/${run.id}`} className="flex items-center gap-3 px-4 py-3.5 transition-colors outline-none hover:bg-muted/60 focus-visible:bg-muted/60">
                      <IconTile icon={run.ticket.source === "user_request" ? MessageSquareText : Ticket} tone={runTone(run.status)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{run.ticket.source === "user_request" ? "Request" : run.ticket.id} · {run.ticket.title}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {run.project_name} · <span className="font-mono">{run.branch ?? `from ${run.base_branch}`}</span>
                          {run.requested_by && <> · by {run.requested_by_id === user.id ? "you" : run.requested_by.name ?? run.requested_by.email}</>}
                        </span>
                      </span>
                      {run.review_status && <Badge variant={run.review_status === "changes_requested" ? "destructive" : "secondary"}>{run.review_status === "approved" ? "Approved" : run.review_status === "changes_requested" ? "Changes requested" : "Awaiting review"}</Badge>}
                      <RunBadge status={run.status} className="hidden sm:inline-flex" />
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <time dateTime={run.created_at} className="shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">{shortAge(run.created_at)}</time>
                        </TooltipTrigger>
                        <TooltipContent>{new Date(run.created_at).toLocaleString()}</TooltipContent>
                      </Tooltip>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </Page>
  );
}
