"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ProjectSectionNav } from "../../../../components/project-section-nav";
import { productionApi, type DeliveryAnalytics, type ReleaseBundle } from "@/lib/production-api";
import { Page, PageHeader } from "../../../../components/ui";
import { useWorkspace } from "../../../../components/workspace-shell";

const lines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const value = (metric: number | null, suffix = "") => metric === null ? "Not available" : `${metric.toFixed(2)}${suffix}`;
export default function ProductionInsightsPage() {
  const { id } = useParams<{ id: string }>();
  const { projects, runs, user, workspaceReady } = useWorkspace();
  const project = projects.find((item) => item.id === id);
  const [bundles, setBundles] = useState<ReleaseBundle[]>([]);
  const [analytics, setAnalytics] = useState<DeliveryAnalytics | null>(null);
  const [version, setVersion] = useState("");
  const [environment, setEnvironment] = useState("production");
  const [runIds, setRunIds] = useState("");
  const [checks, setChecks] = useState("");
  const [rollback, setRollback] = useState("");
  const [days, setDays] = useState(30);
  const [pending, setPending] = useState<ReleaseBundle | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setBundles((await productionApi.bundles(id)).items); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { if (project) void load(); }, [project, load]);
  if (!project) return <Page><PageHeader title={workspaceReady ? "Project not found" : "Loading project..."} /></Page>;
  const canWrite = user.permissions.push_branch;
  const admin = user.role === "super_admin";
  async function draft(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const bundle = await productionApi.draft(id, { version, environment, run_ids: lines(runIds), deployment_checks: lines(checks), rollback_instructions: rollback });
      setBundles((current) => [bundle, ...current]); setVersion("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  async function publish() {
    if (!pending || !confirmed) return;
    setBusy(true); setError("");
    try {
      const published = await productionApi.publish(id, pending);
      setBundles((current) => current.map((item) => item.id === published.id ? published : item)); setPending(null); setConfirmed(false);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  async function metrics() {
    setBusy(true); setError(""); setAnalytics(null);
    try { setAnalytics(await productionApi.analytics(id, days, environment)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  function download(bundle: ReleaseBundle) {
    const url = URL.createObjectURL(new Blob([bundle.markdown], { type: "text/markdown;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "release-bundle.md"; anchor.click(); URL.revokeObjectURL(url);
  }
  return <Page>
    <PageHeader eyebrow="Project controls" title={`${project.name} · production insights`} description="Reviewed release bundles and delivery evidence. Publishing a bundle is internal only; it does not deploy or create an external release." />
    <ProjectSectionNav projectId={id} active="insights" />
    {error && !pending && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    <Card>
      <CardHeader><CardTitle>Draft release bundle</CardTitle><CardDescription>Select merged runs. Notes include ticket links, requirements claims and recorded tests; CI and configured quality gates are refreshed before publication.</CardDescription></CardHeader>
      <CardContent>
        {canWrite ? <form onSubmit={(event) => void draft(event)} className="grid gap-4">
          <Field><FieldLabel htmlFor="bundle-version">Release version</FieldLabel><Input id="bundle-version" value={version} onChange={(event) => setVersion(event.target.value)} required maxLength={200} /></Field>
          <Field><FieldLabel htmlFor="bundle-environment">Environment</FieldLabel><Input id="bundle-environment" value={environment} onChange={(event) => setEnvironment(event.target.value)} required maxLength={100} /></Field>
          <Field><FieldLabel htmlFor="bundle-runs">Merged run IDs (one per line, up to 20)</FieldLabel><Textarea id="bundle-runs" value={runIds} onChange={(event) => setRunIds(event.target.value)} required /></Field>
          <div className="flex flex-wrap gap-2">{runs.filter((run) => run.project_id === id && run.status === "merged").slice(0, 20).map((run) =>
            <Button key={run.id} type="button" size="sm" variant="outline" className="h-auto max-w-full whitespace-normal text-left" onClick={() => setRunIds((current) => [...new Set([...lines(current), run.id])].join("\n"))}>Add {run.ticket.title}</Button>)}</div>
          <Field><FieldLabel htmlFor="bundle-checks">Deployment checks (one per line)</FieldLabel><Textarea id="bundle-checks" value={checks} onChange={(event) => setChecks(event.target.value)} required /></Field>
          <Field><FieldLabel htmlFor="bundle-rollback">Rollback instructions</FieldLabel><Textarea id="bundle-rollback" value={rollback} onChange={(event) => setRollback(event.target.value)} minLength={10} maxLength={4000} required /></Field>
          <Button disabled={busy || loading} type="submit">Draft release notes</Button>
        </form> : <p className="text-sm">Branch-push permission is required to draft bundles.</p>}
      </CardContent>
    </Card>
    <section className="space-y-4" aria-label="Release bundles">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Release bundles</h2><Button variant="outline" disabled={busy || loading} onClick={() => void load()}>Refresh bundles</Button></div>
      {loading ? <div role="status" aria-label="Loading release bundles"><Skeleton className="h-28" /></div> : !error && !bundles.length && <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">No release bundles yet. Draft notes from merged runs when you are ready.</p>}
      {bundles.map((bundle) => <Card key={bundle.id}>
        <CardHeader><CardTitle>{bundle.version} · {bundle.environment} · {bundle.status}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <ul className="text-sm">{bundle.content.source_runs.map((source) => <li key={source.run_id}><Link className="underline" href={`/runs/${source.run_id}`}>{source.title} (PR #{source.pr_number})</Link></li>)}</ul>
          <details><summary className="cursor-pointer rounded-sm text-sm focus-visible:outline-2 focus-visible:outline-ring">Review release notes and rollback guidance</summary><pre tabIndex={0} role="region" aria-label={`Release notes for ${bundle.version}`} className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap rounded border p-3 text-xs">{bundle.markdown}</pre></details>
          <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => download(bundle)}>Download Markdown</Button>
          {admin && bundle.status === "draft" && <Button disabled={busy} onClick={() => { setPending(bundle); setConfirmed(false); setError(""); }}>Review publication</Button>}</div>
        </CardContent>
      </Card>)}
    </section>
    <Dialog open={Boolean(pending)} onOpenChange={(open) => { if (!open && !busy) setPending(null); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Review bundle publication</DialogTitle><DialogDescription>Publish this exact internal bundle? Current CI, merged commit and configured quality policies will be checked again. No deployment occurs.</DialogDescription></DialogHeader>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        {pending && <div className="space-y-3 text-sm">
          <p className="font-medium">{pending.version} · {pending.environment}</p>
          <div className="rounded-lg border p-3"><h3 className="mb-2 font-medium">Deployment checks</h3><ul className="list-disc space-y-1 pl-4">{pending.content.deployment_checks.map((check, index) => <li key={index}>{check}</li>)}</ul><h3 className="mt-3 mb-2 font-medium">Rollback instructions</h3><p className="whitespace-pre-wrap">{pending.content.rollback_instructions}</p></div>
          <label className="flex items-start gap-2"><input className="mt-1 accent-primary" type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={busy} />I reviewed the deployment checks and rollback instructions.</label>
        </div>}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setPending(null)}>Cancel publication</Button><Button disabled={!confirmed || busy} onClick={() => void publish()}>{busy ? "Publishing..." : "Confirm and publish bundle"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    {admin && <Card>
      <CardHeader><CardTitle>Delivery and cost analytics</CardTitle><CardDescription>Observed workflow outcomes and operator-reported health, not an independently measured DORA or production SLA score.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <Field><FieldLabel htmlFor="analytics-days">Window in days</FieldLabel><Input id="analytics-days" type="number" min={1} max={365} value={days} onChange={(event) => setDays(Number(event.target.value))} /></Field>
        <p className="text-sm">Environment: {environment}. Change the environment above to inspect another deployment scope.</p>
        <Button disabled={busy || days < 1 || days > 365 || !environment.trim()} onClick={() => void metrics()}>Load delivery analytics</Button>
        {analytics && <div className="space-y-3 text-sm" aria-live="polite">
          <p>{analytics.days} days · {analytics.environment} · {analytics.runs} runs · {analytics.merged_runs} merged</p>
          <dl className="grid gap-2 sm:grid-cols-2">
            <div><dt>Merge rate</dt><dd>{value(analytics.merge_rate === null ? null : analytics.merge_rate * 100, "%")}</dd></div>
            <div><dt>Request to observed merge</dt><dd>{value(analytics.request_to_observed_merge_seconds, " seconds")} ({analytics.lead_time_samples} samples)</dd></div>
            <div><dt>Successful deployments per day</dt><dd>{value(analytics.deployment_frequency_per_day)}</dd></div>
            <div><dt>Workflow failure rate</dt><dd>{value(analytics.workflow_failure_rate === null ? null : analytics.workflow_failure_rate * 100, "%")}</dd></div>
            <div><dt>Reported recovery time</dt><dd>{value(analytics.reported_recovery_seconds, " seconds")} ({analytics.recovery_samples} samples)</dd></div>
            <div><dt>Estimated run spend</dt><dd>{value(analytics.estimated_run_cost_usd, " USD")} ({analytics.unpriced_runs} unpriced runs)</dd></div>
            <div><dt>Spend per merged fix</dt><dd>{value(analytics.spend_per_merged_fix_usd, " USD")}</dd></div>
            <div><dt>Successful rollbacks</dt><dd>{analytics.rollbacks}</dd></div>
          </dl>
          <ul>{analytics.by_model.map((model) => <li key={model.model}>{model.model}: {model.runs} runs, {model.merged} merged, {model.failed} failed, {value(model.estimated_cost_usd, " USD")}</li>)}</ul>
          <p>{analytics.unresolved_reported_incidents} unresolved reported incidents; {analytics.unclassified_deployments} unclassified deployments; {analytics.legacy_deliveries_without_completion_time} legacy deliveries without completion timestamps.</p>
          <details><summary className="cursor-pointer">Metric definitions and missing-data limitations</summary><ul className="list-disc space-y-2 pl-5">{analytics.methodology.map((text) => <li key={text}>{text}</li>)}</ul></details>
        </div>}
      </CardContent>
    </Card>}
  </Page>;
}
