"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleX,
  Coins,
  History,
  LogIn,
  MessageSquareText,
  PackageCheck,
  Search,
  ShieldCheck,
  Timer,
  Users,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { activityApi, describeUserAgent, type ActivitySummary, type PromptEntry, type SessionStatus, type SignInSession } from "@/lib/activity-api";
import { formatMinutes } from "@/lib/format";
import { compactTokens } from "@/lib/usage-api";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { AuditLog } from "../../components/audit-log";
import { TimeAgo } from "../../components/time-ago";
import { EmptyBlock, Page, PageHeader, RoleBadge, StatCard, StatusBadge, type Tone } from "../../components/ui";
import { UserAvatar, useWorkspace } from "../../components/workspace-shell";

const periods = [7, 30, 90] as const;
const PAGE_SIZE = 25;
const ALL = "all";
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

const sessionStatus: Record<SessionStatus, { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "success" },
  signed_out: { label: "Signed out", tone: "neutral" },
  expired: { label: "Expired", tone: "warning" },
};

type MemberOption = { user_id: string; name: string | null; email: string };

export default function ActivityPage() {
  const { user } = useWorkspace();
  const [days, setDays] = useState<number>(30);
  const [summary, setSummary] = useState<ActivitySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("sessions");
  const allowed = user.permissions.view_activity;

  const load = useCallback(async (period: number) => {
    setLoading(true);
    try {
      setSummary(await activityApi.summary(period));
      setError("");
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (allowed) void load(days);
  }, [allowed, days, load]);

  const memberOptions = useMemo<MemberOption[]>(
    () => (summary?.members ?? []).map(({ user_id, name, email }) => ({ user_id, name, email })),
    [summary],
  );

  if (!allowed) {
    return (
      <Page>
        <PageHeader eyebrow="Team" title="Activity" />
        <EmptyBlock icon={ShieldCheck} title="Only Super admins can view activity" className="py-16" action={<Button asChild variant="outline"><Link href="/team">See your team</Link></Button>}>
          Team health, team-scoped sessions and prompts are visible to the team&apos;s Super admins. You&apos;re a {user.role_label} in {user.org.name}.
        </EmptyBlock>
      </Page>
    );
  }

  const health = summary?.health;

  return (
    <Page>
      <PageHeader
        eyebrow="Team monitoring"
        title="Activity"
        description={`How ${user.org.name} uses SDLC Agent: run health, who's active, their sessions and the prompts they send.`}
        actions={(
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={String(days)}
            onValueChange={(value) => { if (value) setDays(Number(value)); }}
            aria-label="Period"
          >
            {periods.map((period) => (
              <ToggleGroupItem key={period} value={String(period)} className="px-3 data-[state=on]:bg-secondary data-[state=on]:text-foreground">
                {period} days
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      />

      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {!summary || !health ? (
        loading && (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((key) => <Skeleton key={key} className="h-[126px] rounded-xl" />)}
            <Skeleton className="h-72 rounded-xl sm:col-span-2 xl:col-span-4" />
          </div>
        )
      ) : (
        <div className={cn("flex flex-col gap-6 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard icon={Workflow} tone="brand" label="Fix runs" value={health.runs.total.toLocaleString()} hint={`${health.runs.active} in progress · ${health.runs.pushed} pushed · ${health.runs.cancelled} cancelled`} href="/runs" />
            <StatCard
              icon={CircleCheck}
              tone={health.success_rate === null ? "neutral" : health.success_rate >= 80 ? "success" : health.success_rate >= 50 ? "warning" : "danger"}
              label="Success rate"
              value={health.success_rate === null ? "—" : `${Math.round(health.success_rate)}%`}
              hint={health.success_rate === null ? "No finished runs in this period" : "Of finished fix runs"}
            />
            <StatCard icon={Timer} tone="info" label="Avg run time" value={formatMinutes(health.avg_run_minutes)} hint="From start to finish" />
            <StatCard icon={Users} tone="brand" label="Active users" value={health.active_users.toLocaleString()} hint={`of ${summary.members.length} ${summary.members.length === 1 ? "member" : "members"}`} />
            <StatCard icon={MessageSquareText} tone="info" label="Prompts" value={health.prompts.toLocaleString()} hint="Messages sent to the agent" />
            <StatCard icon={Coins} tone="brand" label="Tokens" value={compactTokens(health.tokens)} hint="Chats and fix runs" href="/usage" />
            <StatCard icon={CircleX} tone={health.runs.failed ? "danger" : "neutral"} label="Failed" value={health.runs.failed.toLocaleString()} hint={`${health.runs.needs_input} waiting for input`} href="/runs?status=failed" />
            <StatCard icon={PackageCheck} tone={health.runs.prepared ? "warning" : "neutral"} label="Waiting for push" value={health.runs.prepared.toLocaleString()} hint="Fixes prepared by contributors" href="/runs?status=prepared" />
          </div>

          <FailuresCard failures={health.failures} />
          <MembersTable summary={summary} currentUserId={user.id} isPersonal={user.org.is_personal} />

          <Tabs value={tab} onValueChange={setTab} className="gap-4">
            <TabsList aria-label="Activity details" className="h-9">
              <TabsTrigger value="sessions" className="px-3"><LogIn /> Sessions</TabsTrigger>
              <TabsTrigger value="prompts" className="px-3"><MessageSquareText /> Prompts</TabsTrigger>
              {!user.org.is_personal && <TabsTrigger value="actions" className="px-3"><History /> Actions</TabsTrigger>}
            </TabsList>
            <TabsContent value="sessions"><SessionsTab active={tab === "sessions"} members={memberOptions} /></TabsContent>
            <TabsContent value="prompts"><PromptsTab active={tab === "prompts"} members={memberOptions} /></TabsContent>
            {!user.org.is_personal && <TabsContent value="actions">
              <AuditLog active={tab === "actions"} members={memberOptions} description="What members did in this team, newest first." />
            </TabsContent>}
          </Tabs>
        </div>
      )}
    </Page>
  );
}

function FailuresCard({ failures }: { failures: ActivitySummary["health"]["failures"] }) {
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b py-4">
        <CardTitle className="flex items-center gap-2"><CircleX className="size-4 text-muted-foreground" aria-hidden="true" /> Recent failures</CardTitle>
        <CardDescription>The latest fix runs that failed in this period.</CardDescription>
      </CardHeader>
      {failures.length === 0 ? (
        <p className="px-6 py-5 text-sm text-muted-foreground">No failed runs in this period.</p>
      ) : (
        <ul className="divide-y">
          {failures.map((failure) => (
            <li key={failure.run_id}>
              <Link href={`/runs/${failure.run_id}`} className="flex items-start gap-3 px-4 py-3 transition-colors outline-none hover:bg-muted/60 focus-visible:bg-muted/60">
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-danger-soft text-destructive"><CircleX className="size-4" aria-hidden="true" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{failure.ticket_id} · {failure.project}</span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{failure.error ?? "No error was recorded."}</span>
                </span>
                <span className="shrink-0 pt-0.5 text-xs"><TimeAgo value={failure.finished_at} fallback="" /></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function MembersTable({ summary, currentUserId, isPersonal }: { summary: ActivitySummary; currentUserId: string; isPersonal: boolean }) {
  const members = [...summary.members].sort((a, b) => (b.last_active_at ?? "").localeCompare(a.last_active_at ?? ""));
  const num = (value: number) => <span className={cn("tabular-nums", value === 0 && "text-muted-foreground")}>{value.toLocaleString()}</span>;
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b py-4">
        <CardTitle className="flex items-center gap-2"><Users className="size-4 text-muted-foreground" aria-hidden="true" /> Members</CardTitle>
        <CardDescription>Activity per member over the last {summary.health.period_days} days.</CardDescription>
      </CardHeader>
      {members.length === 0 ? (
        <p className="px-6 py-5 text-sm text-muted-foreground">No members yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Member</TableHead>
              <TableHead className="text-right">Sessions</TableHead>
              <TableHead className="text-right">Active time</TableHead>
              <TableHead className="text-right">Prompts</TableHead>
              <TableHead className="text-right">Runs started</TableHead>
              <TableHead className="text-right">Pushed</TableHead>
              <TableHead className="text-right">Failed</TableHead>
              <TableHead className="text-right">PRs raised</TableHead>
              <TableHead className="text-right">PRs closed</TableHead>
              <TableHead className="text-right">Tokens</TableHead>
              <TableHead className="pr-4">Last active</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => (
              <TableRow key={member.user_id} className={member.is_active ? undefined : "opacity-60"}>
                <TableCell className="pl-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <UserAvatar user={{ name: member.name, email: member.email, picture_url: null }} className="size-8" />
                    <div className="min-w-0 space-y-0.5">
                      <p className="truncate font-medium">
                        {member.name ?? member.email}
                        {member.user_id === currentUserId && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                      </p>
                      <div className="flex items-center gap-1.5">
                        {isPersonal ? <span className="text-xs">Admin user</span> : <RoleBadge role={member.role} className="h-5 px-2 text-[11px]" />}
                        {!member.is_active && <StatusBadge className="h-5 px-2 text-[11px]">Deactivated</StatusBadge>}
                      </div>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="text-right">{num(member.sessions)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatMinutes(member.active_minutes)}</TableCell>
                <TableCell className="text-right">{num(member.prompts)}</TableCell>
                <TableCell className="text-right">{num(member.runs_started)}</TableCell>
                <TableCell className="text-right">{num(member.runs_pushed)}</TableCell>
                <TableCell className={cn("text-right", member.runs_failed > 0 && "text-destructive")}>{num(member.runs_failed)}</TableCell>
                <TableCell className="text-right">{num(member.prs_raised)}</TableCell>
                <TableCell className="text-right">{num(member.prs_closed)}</TableCell>
                <TableCell className="text-right tabular-nums">{compactTokens(member.tokens)}</TableCell>
                <TableCell className="pr-4"><TimeAgo value={member.last_active_at ?? member.last_sign_in_at} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

function MemberFilter({ members, value, onChange }: { members: MemberOption[]; value: string; onChange: (value: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-48" aria-label="Filter by member"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All members</SelectItem>
        {members.map((member) => <SelectItem key={member.user_id} value={member.user_id}>{member.name ?? member.email}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function LoadMore({ visible, loading, onClick }: { visible: boolean; loading: boolean; onClick: () => void }) {
  if (!visible) return null;
  return (
    <div className="border-t p-3 text-center">
      <Button variant="ghost" size="sm" disabled={loading} onClick={onClick}>
        {loading && <Spinner data-icon="inline-start" />}
        {loading ? "Loading…" : "Load more"}
      </Button>
    </div>
  );
}

function SessionsTab({ active, members }: { active: boolean; members: MemberOption[] }) {
  const [member, setMember] = useState(ALL);
  const [items, setItems] = useState<SignInSession[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const userId = member === ALL ? null : member;

  useEffect(() => {
    if (!active) return;
    let current = true;
    setItems(null);
    activityApi.sessions({ user_id: userId, limit: PAGE_SIZE })
      .then((page) => {
        if (!current) return;
        setItems(page.items);
        setNext(page.next_before);
        setError("");
      })
      .catch((reason: unknown) => { if (current) setError(errorText(reason)); });
    return () => { current = false; };
  }, [active, userId]);

  async function loadMore() {
    if (!next) return;
    setLoadingMore(true);
    try {
      const page = await activityApi.sessions({ user_id: userId, before: next, limit: PAGE_SIZE });
      setItems((list) => [...(list ?? []), ...page.items]);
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
          <CardTitle className="flex items-center gap-2"><LogIn className="size-4 text-muted-foreground" aria-hidden="true" /> Team session activity</CardTitle>
          <CardDescription>When members signed in, how long they stayed and from where, newest first.</CardDescription>
        </div>
        <MemberFilter members={members} value={member} onChange={setMember} />
      </CardHeader>
      <CardContent className="p-0">
        {error ? (
          <p className="px-6 py-5 text-sm text-destructive" role="alert">{error}</p>
        ) : items === null ? (
          <div className="flex flex-col gap-3 p-4">{[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-10 w-full" />)}</div>
        ) : items.length === 0 ? (
          <EmptyBlock icon={LogIn} title="No sessions" className="m-4">Sessions appear after members use this team. Account-wide sign-in history is not included.</EmptyBlock>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Member</TableHead>
                  <TableHead>First active in team</TableHead>
                  <TableHead className="hidden md:table-cell">Last active</TableHead>
                  <TableHead className="text-right">Approx. active time</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden lg:table-cell">IP address</TableHead>
                  <TableHead className="hidden pr-4 lg:table-cell">Browser</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((session) => {
                  const status = sessionStatus[session.status] ?? { label: session.status, tone: "neutral" as Tone };
                  return (
                    <TableRow key={session.id}>
                      <TableCell className="pl-4">
                        <p className="truncate font-medium">{session.name ?? session.email}</p>
                        {session.name && <p className="truncate text-xs text-muted-foreground">{session.email}</p>}
                      </TableCell>
                      <TableCell><TimeAgo value={session.signed_in_at} /></TableCell>
                      <TableCell className="hidden md:table-cell"><TimeAgo value={session.last_active_at} /></TableCell>
                      <TableCell className="text-right tabular-nums">{formatMinutes(session.duration_minutes)}</TableCell>
                      <TableCell>
                        <span title={session.ended_reason ?? undefined}><StatusBadge tone={status.tone}>{status.label}</StatusBadge></span>
                      </TableCell>
                      <TableCell className="hidden font-mono text-xs text-muted-foreground lg:table-cell">{session.ip ?? "—"}</TableCell>
                      <TableCell className="hidden pr-4 text-muted-foreground lg:table-cell" title={session.user_agent ?? undefined}>{describeUserAgent(session.user_agent)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <LoadMore visible={Boolean(next)} loading={loadingMore} onClick={() => void loadMore()} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function PromptsTab({ active, members }: { active: boolean; members: MemberOption[] }) {
  const [member, setMember] = useState(ALL);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<PromptEntry[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const userId = member === ALL ? null : member;

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    setItems(null);
    activityApi.prompts({ user_id: userId, search: search || null, limit: PAGE_SIZE })
      .then((page) => {
        if (!current) return;
        setItems(page.items);
        setNext(page.next_before);
        setError("");
      })
      .catch((reason: unknown) => { if (current) setError(errorText(reason)); });
    return () => { current = false; };
  }, [active, userId, search]);

  async function loadMore() {
    if (next === null) return;
    setLoadingMore(true);
    try {
      const page = await activityApi.prompts({ user_id: userId, search: search || null, before: next, limit: PAGE_SIZE });
      setItems((list) => [...(list ?? []), ...page.items]);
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
          <CardTitle className="flex items-center gap-2"><MessageSquareText className="size-4 text-muted-foreground" aria-hidden="true" /> Prompts</CardTitle>
          <CardDescription>Messages members sent to the agent, newest first.</CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <InputGroup className="h-8 w-56">
            <InputGroupAddon><Search /></InputGroupAddon>
            <InputGroupInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search prompts" aria-label="Search prompts" maxLength={200} />
          </InputGroup>
          <MemberFilter members={members} value={member} onChange={setMember} />
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {error ? (
          <p className="px-6 py-5 text-sm text-destructive" role="alert">{error}</p>
        ) : items === null ? (
          <div className="flex flex-col gap-3 p-4">{[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-14 w-full" />)}</div>
        ) : items.length === 0 ? (
          <EmptyBlock icon={MessageSquareText} title={search ? "No matching prompts" : "No prompts yet"} className="m-4">
            {search ? "Try different words or another member." : "Prompts appear here once members chat with the agent."}
          </EmptyBlock>
        ) : (
          <>
            <ul className="divide-y">
              {items.map((prompt) => <PromptRow key={prompt.id} prompt={prompt} />)}
            </ul>
            <LoadMore visible={next !== null} loading={loadingMore} onClick={() => void loadMore()} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function PromptRow({ prompt }: { prompt: PromptEntry }) {
  const [expanded, setExpanded] = useState(false);
  const long = prompt.content.length > 240 || prompt.content.split("\n").length > 3;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <UserAvatar user={{ name: prompt.name, email: prompt.email, picture_url: null }} className="mt-0.5 size-8" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-medium">{prompt.name ?? prompt.email}</span>
          <span className="text-xs"><TimeAgo value={prompt.created_at} /></span>
          <span className="max-w-64 truncate text-xs text-muted-foreground" title={prompt.chat_title}>in “{prompt.chat_title}”</span>
          {prompt.project && <Badge variant="outline" className="text-[11px]">{prompt.project}</Badge>}
        </div>
        <p className={cn("text-sm break-words whitespace-pre-wrap text-pretty text-muted-foreground", !expanded && "line-clamp-3")}>{prompt.content}</p>
        {long && (
          <Button variant="link" size="xs" className="h-auto px-0 text-muted-foreground" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
            {expanded ? "Show less" : "Show more"} <ChevronDown className={cn("transition-transform", expanded && "rotate-180")} data-icon="inline-end" />
          </Button>
        )}
      </div>
    </li>
  );
}
