"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BarChart3, Bot, CircleAlert, CircleDollarSign, Coins, Gauge, Pencil, Wrench } from "lucide-react";
import { toast } from "sonner";
import type { RunStatus } from "@/lib/api";
import { compactTokens, formatCost, usageApi, type UsageBreakdown, type UsageSummary } from "@/lib/usage-api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyBlock, Page, PageHeader, runStatusLabel, StatCard, StatusBadge, type Tone } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";

const periods = [7, 30, 90] as const;
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
const fullNumber = (value: number) => value.toLocaleString();
const shortDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function budgetTone(percent: number | null): Tone {
  if (percent === null) return "neutral";
  if (percent >= 100) return "danger";
  if (percent >= 80) return "warning";
  return "success";
}

export default function UsagePage() {
  const { user } = useWorkspace();
  const isAdmin = user.permissions.manage_team;
  const [days, setDays] = useState<number>(30);
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);

  const load = useCallback(async (period: number) => {
    setLoading(true);
    try {
      setSummary(await usageApi.summary(period));
      setError("");
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(days); }, [days, load]);

  const totals = summary?.totals;
  const budget = summary?.budget;
  const costHint = !summary?.prices_configured
    ? "Set USAGE_PRICES on the API to estimate cost"
    : totals?.cost_partial ? "Some models have no price configured" : "Estimate from configured prices";

  return (
    <Page>
      <PageHeader
        eyebrow={summary?.scope === "self" ? "Your activity" : "Workspace"}
        title="Usage"
        description={summary?.scope === "self"
          ? "Tokens used by your chats and fix runs. Super admins can see the whole team."
          : "AI tokens used across chats and fix runs, and how the month is tracking against your budget."}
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

      {!summary ? (
        loading && (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-[126px] rounded-xl" />)}
            <Skeleton className="h-72 rounded-xl sm:col-span-2 xl:col-span-4" />
          </div>
        )
      ) : (
        <div className={loading ? "flex flex-col gap-6 opacity-60 transition-opacity" : "flex flex-col gap-6 transition-opacity"} aria-busy={loading}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard icon={Coins} label="Total tokens" value={compactTokens(totals!.total_tokens)} hint={`${compactTokens(totals!.input_tokens)} in · ${compactTokens(totals!.output_tokens)} out`} tone="brand" />
            <StatCard
              icon={Bot}
              label="Chat vs fix runs"
              value={<span>{compactTokens(totals!.chat_tokens)}<span className="text-lg font-normal text-muted-foreground"> / {compactTokens(totals!.run_tokens)}</span></span>}
              hint={`${fullNumber(totals!.chat_replies)} chat replies · ${fullNumber(totals!.runs)} fix runs`}
              tone="info"
            />
            <StatCard icon={CircleDollarSign} label="Estimated cost" value={formatCost(totals!.cost)} hint={costHint} tone={totals!.cost === null ? "neutral" : "success"} />
            <StatCard
              icon={Gauge}
              label="Budget used"
              value={budget!.percent_used === null ? "—" : `${budget!.percent_used}%`}
              hint={budget!.monthly_token_budget === null ? "No monthly budget set" : `${compactTokens(budget!.month_to_date_tokens)} of ${compactTokens(budget!.monthly_token_budget)} this month`}
              tone={budgetTone(budget!.percent_used)}
            />
          </div>

          <DailyChart daily={summary.daily} />

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
            <Breakdowns summary={summary} />
            <div className="flex flex-col gap-6">
              <BudgetCard budget={summary.budget} canEdit={isAdmin} onEdit={() => setEditing(true)} />
              <RunStatusCard statuses={summary.runs_by_status} />
            </div>
          </div>
        </div>
      )}

      {isAdmin && summary && (
        <BudgetDialog
          open={editing}
          onOpenChange={setEditing}
          current={summary.budget.monthly_token_budget}
          onSaved={() => load(days)}
        />
      )}
    </Page>
  );
}

function DailyChart({ daily }: { daily: UsageSummary["daily"] }) {
  const max = Math.max(1, ...daily.map((day) => day.total_tokens));
  const total = daily.reduce((sum, day) => sum + day.total_tokens, 0);
  const labelEvery = Math.ceil(daily.length / 6);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><BarChart3 className="size-4 text-muted-foreground" aria-hidden="true" /> Daily tokens</CardTitle>
        <CardDescription>Peak day {compactTokens(max)} tokens (UTC days).</CardDescription>
        <CardAction className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-chart-1" aria-hidden="true" /> Chat</span>
          <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-chart-3" aria-hidden="true" /> Fix runs</span>
        </CardAction>
      </CardHeader>
      <CardContent>
        {total === 0 ? (
          <EmptyBlock icon={BarChart3} title="No usage in this period">Chat with the agent or start a fix run and token usage will appear here.</EmptyBlock>
        ) : (
          <div>
            <div className="flex h-48 items-end gap-px border-b sm:gap-0.5" role="img" aria-label={`Daily token usage over ${daily.length} days`}>
              {daily.map((day) => (
                <Tooltip key={day.date}>
                  <TooltipTrigger asChild>
                    <div className="group flex h-full min-w-0 flex-1 flex-col justify-end rounded-t-sm hover:bg-muted/60">
                      <div className="bg-chart-3 transition-opacity group-hover:opacity-80" style={{ height: `${(day.run_tokens / max) * 100}%` }} />
                      <div className="rounded-t-[2px] bg-chart-1 transition-opacity group-hover:opacity-80" style={{ height: `${(day.chat_tokens / max) * 100}%`, order: -1 }} />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p className="font-medium">{shortDate(day.date)}</p>
                    <p>{fullNumber(day.total_tokens)} tokens · chat {fullNumber(day.chat_tokens)} · runs {fullNumber(day.run_tokens)}</p>
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
            <div className="mt-2 flex text-[11px] text-muted-foreground tabular-nums" aria-hidden="true">
              {daily.map((day, index) => (
                <span key={day.date} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">
                  {index % labelEvery === 0 ? shortDate(day.date) : ""}
                </span>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Breakdowns({ summary }: { summary: UsageSummary }) {
  const tabs: Array<{ id: string; label: string; rows: UsageBreakdown[]; unit: string }> = [
    { id: "model", label: "By model", rows: summary.by_model, unit: "Model" },
    { id: "project", label: "By project", rows: summary.by_project, unit: "Project" },
    ...(summary.scope === "org" ? [{ id: "user", label: "By member", rows: summary.by_user, unit: "Member" }] : []),
  ];
  return (
    <Card className="gap-0 py-0">
      <Tabs defaultValue="model" className="gap-0">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3 border-b py-4">
          <CardTitle>Breakdown</CardTitle>
          <TabsList aria-label="Breakdown" className="h-8">
            {tabs.map((tab) => <TabsTrigger key={tab.id} value={tab.id} className="px-2.5">{tab.label}</TabsTrigger>)}
          </TabsList>
        </CardHeader>
        {tabs.map((tab) => (
          <TabsContent key={tab.id} value={tab.id}>
            <BreakdownTable rows={tab.rows} unit={tab.unit} total={summary.totals.total_tokens} showCost={summary.prices_configured} />
          </TabsContent>
        ))}
      </Tabs>
    </Card>
  );
}

function BreakdownTable({ rows, unit, total, showCost }: { rows: UsageBreakdown[]; unit: string; total: number; showCost: boolean }) {
  if (rows.length === 0) return <p className="px-6 py-5 text-sm text-muted-foreground">No usage in this period.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="pl-4">{unit}</TableHead>
          <TableHead className="hidden text-right sm:table-cell">Requests</TableHead>
          <TableHead className="hidden text-right md:table-cell">Input</TableHead>
          <TableHead className="hidden text-right md:table-cell">Output</TableHead>
          <TableHead className="text-right">Total</TableHead>
          {showCost && <TableHead className="pr-4 text-right">Cost</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const share = total ? (row.total_tokens / total) * 100 : 0;
          return (
            <TableRow key={row.key ?? row.label}>
              <TableCell className="pl-4">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="truncate font-medium">{row.label}</span>
                  <div className="h-1 w-full max-w-48 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <div className="h-full rounded-full bg-chart-2" style={{ width: `${share}%` }} />
                  </div>
                </div>
              </TableCell>
              <TableCell className="hidden text-right tabular-nums sm:table-cell">{fullNumber(row.requests)}</TableCell>
              <TableCell className="hidden text-right text-muted-foreground tabular-nums md:table-cell">{compactTokens(row.input_tokens)}</TableCell>
              <TableCell className="hidden text-right text-muted-foreground tabular-nums md:table-cell">{compactTokens(row.output_tokens)}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">
                {compactTokens(row.total_tokens)}
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">{Math.round(share)}%</span>
              </TableCell>
              {showCost && <TableCell className="pr-4 text-right tabular-nums">{formatCost(row.cost)}</TableCell>}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function BudgetCard({ budget, canEdit, onEdit }: { budget: UsageSummary["budget"]; canEdit: boolean; onEdit: () => void }) {
  const month = new Date(budget.month_start).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
  const tone = budgetTone(budget.percent_used);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Gauge className="size-4 text-muted-foreground" aria-hidden="true" /> Monthly budget</CardTitle>
        <CardDescription>{month} · whole workspace</CardDescription>
        {canEdit && (
          <CardAction>
            <Button variant="ghost" size="sm" onClick={onEdit}><Pencil data-icon="inline-start" /> Edit</Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {budget.monthly_token_budget === null ? (
          <p className="text-sm text-muted-foreground">
            No budget set. {fullNumber(budget.month_to_date_tokens)} tokens used so far this month.
            {!canEdit && " A Super admin can set one."}
          </p>
        ) : (
          <>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums">{compactTokens(budget.month_to_date_tokens)}</span>
              <span className="text-sm text-muted-foreground tabular-nums">of {compactTokens(budget.monthly_token_budget)}</span>
            </div>
            <Progress value={Math.min(100, budget.percent_used ?? 0)} aria-label="Budget used" />
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{budget.percent_used}% used</span>
              {tone === "danger" ? <StatusBadge tone="danger">Over budget</StatusBadge> : tone === "warning" ? <StatusBadge tone="warning">Nearly used</StatusBadge> : <StatusBadge tone="success">On track</StatusBadge>}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RunStatusCard({ statuses }: { statuses: UsageSummary["runs_by_status"] }) {
  const total = statuses.reduce((sum, item) => sum + item.count, 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Wrench className="size-4 text-muted-foreground" aria-hidden="true" /> Fix runs</CardTitle>
        <CardDescription>{total === 0 ? "No runs in this period." : `${fullNumber(total)} run${total === 1 ? "" : "s"} by outcome`}</CardDescription>
      </CardHeader>
      {total > 0 && (
        <CardContent>
          <ul className="flex flex-col gap-2 text-sm">
            {statuses.map((item) => (
              <li key={item.status} className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">{runStatusLabel(item.status as RunStatus)}</span>
                <span className="font-medium tabular-nums">{fullNumber(item.count)}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      )}
    </Card>
  );
}

function BudgetDialog({ open, onOpenChange, current, onSaved }: { open: boolean; onOpenChange: (open: boolean) => void; current: number | null; onSaved: () => Promise<void> }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "clear">("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setValue(current === null ? "" : String(current));
      setError("");
    }
  }, [open, current]);

  const parsed = Number(value.replaceAll(/[,_\s]/g, ""));
  const invalid = value.trim() !== "" && (!Number.isSafeInteger(parsed) || parsed <= 0);

  async function save(budget: number | null) {
    setBusy(budget === null ? "clear" : "save");
    setError("");
    try {
      await usageApi.setBudget(budget);
      toast.success(budget === null ? "Monthly budget removed." : `Monthly budget set to ${budget.toLocaleString()} tokens.`);
      onOpenChange(false);
      await onSaved();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy("");
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalid || !value.trim()) return;
    void save(parsed);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Monthly token budget</DialogTitle>
          <DialogDescription>Track the workspace&apos;s combined chat and fix-run tokens against a monthly limit. Usage resets on the 1st (UTC).</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <FieldGroup>
            {error && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Field data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="budget-tokens">Tokens per month</FieldLabel>
              <Input
                id="budget-tokens"
                inputMode="numeric"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder="e.g. 5,000,000"
                aria-invalid={invalid || undefined}
                autoFocus
              />
              <FieldDescription>{invalid ? "Enter a whole number greater than zero." : value.trim() && !invalid ? `${parsed.toLocaleString()} tokens` : "Leave a budget unset for unlimited usage."}</FieldDescription>
            </Field>
            <DialogFooter>
              {current !== null && (
                <Button type="button" variant="ghost" className="sm:mr-auto" disabled={Boolean(busy)} onClick={() => void save(null)}>
                  {busy === "clear" && <Spinner data-icon="inline-start" />}
                  Remove budget
                </Button>
              )}
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={Boolean(busy) || invalid || !value.trim()}>
                {busy === "save" && <Spinner data-icon="inline-start" />}
                {busy === "save" ? "Saving…" : "Save budget"}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
