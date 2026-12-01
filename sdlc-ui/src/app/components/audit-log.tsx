"use client";

import { useEffect, useState } from "react";
import { History } from "lucide-react";
import { toast } from "sonner";
import { actionCategories, actionLabel, roleLabel, teamApi, type AuditEntry, type Member } from "@/lib/team-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { TimeAgo } from "./time-ago";
import { EmptyBlock } from "./ui";
import { UserAvatar } from "./workspace-shell";

const ALL = "all";
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

export function auditDetail(entry: AuditEntry): string {
  const detail = entry.detail;
  const text = (key: string) => (typeof detail[key] === "string" || typeof detail[key] === "number" ? String(detail[key]) : null);
  const parts: string[] = [];
  if (text("email")) parts.push(text("email")!);
  if (entry.action === "team.member_role_change") parts.push(`${roleLabel(text("from") ?? "")} → ${roleLabel(text("to") ?? "")}`);
  else if (entry.action === "team.rename") parts.push(`${text("from") ?? ""} → ${text("to") ?? ""}`);
  else if (entry.action === "usage.budget_update") {
    const format = (value: unknown) => (typeof value === "number" ? `${value.toLocaleString()} tokens` : "no limit");
    parts.push(`${format(detail.from)} → ${format(detail.to)}`);
  } else if (text("role")) parts.push(roleLabel(text("role")!));
  if (text("prepared_by")) parts.push(`prepared by ${text("prepared_by")}`);
  for (const key of ["name", "method", "provider", "repository", "ticket", "kind", "pr_url"]) if (text(key)) parts.push(text(key)!);
  return parts.join(" · ");
}

/** The team's audit log with action-category and member filters (Super admin only). */
export function AuditLog({ active, members, description = "Security-relevant changes in this team, newest first." }: {
  active: boolean;
  /** Members offered in the actor filter. */
  members: Array<Pick<Member, "email" | "name">>;
  description?: string;
}) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [filter, setFilter] = useState(ALL);
  const [actor, setActor] = useState(ALL);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const params = { limit: 25, action: filter === ALL ? null : filter, actor: actor === ALL ? null : actor };

  useEffect(() => {
    if (!active) return;
    let current = true;
    setEntries(null);
    teamApi.audit({ limit: 25, action: filter === ALL ? null : filter, actor: actor === ALL ? null : actor })
      .then((page) => {
        if (!current) return;
        setEntries(page.items);
        setNext(page.next_before);
        setError("");
      })
      .catch((reason: unknown) => { if (current) setError(errorText(reason)); });
    return () => { current = false; };
  }, [active, filter, actor]);

  async function loadMore() {
    if (!next) return;
    setLoadingMore(true);
    try {
      const page = await teamApi.audit({ ...params, before: next });
      setEntries((list) => [...(list ?? []), ...page.items]);
      setNext(page.next_before);
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 border-b py-4">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2"><History className="size-4 text-muted-foreground" aria-hidden="true" /> Audit log</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={actor} onValueChange={setActor}>
            <SelectTrigger size="sm" className="w-48" aria-label="Filter by member"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All members</SelectItem>
              {members.map((member) => <SelectItem key={member.email} value={member.email}>{member.name ?? member.email}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger size="sm" className="w-48" aria-label="Filter by action"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All activity</SelectItem>
              {actionCategories.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {error ? (
          <p className="px-6 py-5 text-sm text-destructive" role="alert">{error}</p>
        ) : entries === null ? (
          <div className="flex flex-col gap-3 p-4">{[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-10 w-full" />)}</div>
        ) : entries.length === 0 ? (
          <EmptyBlock icon={History} title="No activity yet" className="m-4">Changes to members, invitations, projects, runs and budgets show up here.</EmptyBlock>
        ) : (
          <>
            <ul className="divide-y">
              {entries.map((entry) => {
                const detail = auditDetail(entry);
                return (
                  <li key={entry.id} className="flex items-start gap-3 px-4 py-3">
                    <UserAvatar user={{ name: entry.actor_name, email: entry.actor, picture_url: entry.actor_picture_url }} className="mt-0.5 size-8" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">
                        <span className="font-medium">{entry.actor_name ?? entry.actor}</span>{" "}
                        <span className="text-muted-foreground">{actionLabel(entry.action).replace(/^./, (first) => first.toLowerCase())}</span>
                      </p>
                      {detail && <p className="truncate text-xs text-muted-foreground">{detail}</p>}
                    </div>
                    <span className="shrink-0 pt-0.5 text-xs"><TimeAgo value={entry.created_at} /></span>
                  </li>
                );
              })}
            </ul>
            {next && (
              <div className="border-t p-3 text-center">
                <Button variant="ghost" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                  {loadingMore && <Spinner data-icon="inline-start" />}
                  {loadingMore ? "Loading…" : "Load more"}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
