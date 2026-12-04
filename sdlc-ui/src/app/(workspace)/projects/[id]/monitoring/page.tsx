"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { monitoringApi, type MonitoringConfig, type MonitoringProposal } from "@/lib/monitoring-api";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ActionConfirmation, type PendingAction } from "../../../../components/action-confirmation";
import { ProjectSectionNav } from "../../../../components/project-section-nav";
import { Page, PageHeader, StatusBadge } from "../../../../components/ui";
import { useWorkspace } from "../../../../components/workspace-shell";

export default function MonitoringPage() {
  const { id } = useParams<{ id: string }>();
  const { projects, user, workspaceReady } = useWorkspace();
  const project = projects.find((item) => item.id === id);
  const [config, setConfig] = useState<MonitoringConfig | null>(null);
  const [items, setItems] = useState<MonitoringProposal[]>([]);
  const [secret, setSecret] = useState<{ projectId: string; value: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [confirmation, setConfirmation] = useState<PendingAction | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [settings, proposals] = await Promise.all([monitoringApi.config(id), monitoringApi.proposals(id)]);
      setConfig(settings); setItems(proposals.items); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { if (project) void load(); }, [project, load]);
  if (!project) return <Page><PageHeader title={workspaceReady ? "Project not found" : "Loading project…"} /></Page>;

  async function action(work: () => Promise<void>) {
    setBusy(true); setError("");
    try { await work(); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  return <Page>
    <PageHeader eyebrow="Project controls" title={`${project.name} · monitoring`} description="Alerts create proposals only. A person must review and approve each fix." actions={<Button variant="outline" disabled={loading || busy} onClick={() => void load()}>Refresh monitoring</Button>} />
    <ProjectSectionNav projectId={id} active="monitoring" />
    {error && <Alert variant="destructive"><AlertDescription>{error} Use Refresh monitoring to retry.</AlertDescription></Alert>}
    {loading && !config ? <div role="status" aria-label="Loading monitoring"><Skeleton className="h-52" /></div> : <Card>
      <CardHeader><CardTitle><h2>Webhook setup</h2></CardTitle><CardDescription>A generic normalized JSON adapter, not a native Azure Monitor or Sentry endpoint.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2"><StatusBadge tone={config?.enabled ? "info" : "neutral"}>{config ? config.enabled ? "Enabled" : "Disabled" : "Unavailable"}</StatusBadge>{config && <StatusBadge>{config.configured ? "Secret configured" : "Secret not configured"}</StatusBadge>}</div>
        <div className="rounded-lg border bg-muted/40 p-3"><p className="mb-1 text-xs font-medium text-muted-foreground">POST endpoint</p><code className="block break-all text-xs">{API_URL}/webhooks/monitoring/{id}</code></div>
        <p className="text-sm text-muted-foreground">Your adapter must send <code>Authorization: Bearer &lt;secret&gt;</code>. Alerts never automatically deploy, roll back or approve a fix.</p>
        {user.permissions.manage_team && config && <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => void action(async () => { await monitoringApi.setConfig(id, !config.enabled); })}>{config.enabled ? "Disable monitoring" : "Enable monitoring"}</Button>
          <Button disabled={busy} variant="outline" onClick={() => setConfirmation({
            title: "Generate a new webhook secret?", description: "Any existing webhook secret will immediately stop working. Update your adapter after copying the new secret.", label: "Confirm secret rotation", destructive: true,
            run: () => action(async () => { setSecret({ projectId: id, value: (await monitoringApi.rotate(id)).secret }); }),
          })}>Generate / rotate secret</Button>
        </div>}
        {secret?.projectId === id && <div role="status" className="space-y-2 rounded-lg border border-warning/40 bg-warning-soft p-3"><p className="font-medium">Copy this secret now; it will not be shown again.</p><code className="block break-all text-xs">{secret.value}</code><Button variant="outline" size="sm" onClick={() => setSecret(null)}>Dismiss</Button></div>}
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Advanced: webhook payload and adapter requirements</summary>
          <p className="my-3 text-xs text-muted-foreground">Send JSON fields <code>delivery_id, source, service, environment, observedAt, severity, summary</code> and optional <code>release_id</code>. Use an ISO 8601 timestamp with timezone. Keep the delivery ID stable across retries.</p>
          <pre tabIndex={0} role="region" aria-label="Example monitoring payload" className="max-w-full overflow-auto rounded-lg bg-muted p-3 text-xs">{JSON.stringify({ delivery_id: "alert-123", source: "my-adapter", service: "api", environment: "production", observedAt: "2026-12-01T00:00:00Z", severity: "high", summary: "Latency elevated" }, null, 2)}</pre>
          <p className="mt-3 text-xs text-muted-foreground">Use your own adapter to translate provider events and securely add the project secret. Summary is limited to 2,000 characters; never send credentials or personal data.</p>
        </details>
      </CardContent>
    </Card>}
    <section className="space-y-4" aria-labelledby="monitoring-proposals">
      <h2 id="monitoring-proposals" className="text-base font-semibold">Proposals</h2>
      {!loading && !error && !items.length && <Card><CardContent className="py-6 text-sm text-muted-foreground">No proposals yet. Once your adapter sends an alert, review it here before starting any work.</CardContent></Card>}
      {items.map((item) => <Card key={item.id}>
        <CardHeader><div className="flex flex-wrap items-center justify-between gap-2"><CardTitle><h3>{item.alert.service}</h3></CardTitle><div className="flex gap-2"><StatusBadge tone={item.alert.severity === "high" || item.alert.severity === "critical" ? "warning" : "neutral"}>{item.alert.severity}</StatusBadge><StatusBadge>{item.status}</StatusBadge></div></div></CardHeader>
        <CardContent className="space-y-3">
          <p className="whitespace-pre-wrap">{item.alert.summary}</p>
          <p className="text-xs text-muted-foreground">Source: {item.alert.source} · Environment: {item.alert.environment} · Observed: {new Date(item.alert.observedAt).toLocaleString()}</p>
          <p className="text-sm">Release: {item.release_id ? `${item.release_version ?? item.release_id} (${item.correlation === "candidate" ? "candidate, not confirmed" : "explicit"})` : "not correlated"}</p>
          {item.run_id && <Button asChild size="sm" variant="outline"><Link href={`/runs/${item.run_id}`}>View run</Link></Button>}
          {(item.status === "pending" || item.status === "approving") && user.permissions.start_fix && <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => setConfirmation({
              title: item.status === "approving" ? "Reconcile this approval?" : "Approve this alert?",
              description: "This can start a normal fix run and may push a branch if your current role and project policy permit publication.", label: "Confirm fix approval",
              run: () => action(async () => { await monitoringApi.approve(id, item.id); }),
            })}>{item.status === "approving" ? "Reconcile approval" : "Approve fix"}</Button>
            <Button disabled={busy} variant="outline" onClick={() => setConfirmation({
              title: "Reject this proposal?", description: "This dismisses the proposal without starting a fix run.", label: "Confirm rejection", destructive: true,
              run: () => action(async () => { await monitoringApi.reject(id, item.id); }),
            })}>Reject</Button>
          </div>}
        </CardContent>
      </Card>)}
    </section>
    <ActionConfirmation action={confirmation} busy={busy} onClose={() => setConfirmation(null)} />
  </Page>;
}
