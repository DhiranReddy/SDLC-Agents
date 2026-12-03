"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { monitoringApi, type MonitoringConfig, type MonitoringProposal } from "@/lib/monitoring-api";
import { Button } from "@/components/ui/button";
import { Page, PageHeader } from "../../../../components/ui";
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
  const load = useCallback(async () => {
    try {
      const [settings, proposals] = await Promise.all([monitoringApi.config(id), monitoringApi.proposals(id)]);
      setConfig(settings); setItems(proposals.items); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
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
    <PageHeader title={`${project.name} · monitoring`} description="Alerts create proposals only. A person must review and approve each fix." />
    {error && <p role="alert">{error}</p>}
    <section className="space-y-3 rounded border p-4">
      <h2 className="font-semibold">Webhook setup</h2>
      <p>Generic normalized JSON adapter only; this is not a native Azure Monitor or Sentry endpoint.</p>
      <p>POST <code>{API_URL}/webhooks/monitoring/{id}</code> with <code>Authorization: Bearer &lt;secret&gt;</code>.</p>
      <p>Send JSON fields <code>delivery_id, source, service, environment, observedAt, severity, summary</code> and optional <code>release_id</code>. Use an ISO 8601 timestamp with timezone. The delivery ID must be stable across retries.</p>
      <pre className="overflow-auto text-sm">{JSON.stringify({ delivery_id: "alert-123", source: "my-adapter", service: "api", environment: "production", observedAt: "2025-01-03T00:00:00Z", severity: "high", summary: "Latency elevated" }, null, 2)}</pre>
      <p>Use your own adapter to translate provider events to this format and securely add the project secret. Summary is limited to 2,000 characters; do not send credentials or personal data.</p>
      <p>Status: {config ? (config.enabled ? "Enabled" : "Disabled") : "Loading"}; secret {config?.configured ? "configured" : "not configured"}.</p>
      {user.permissions.manage_team && config && <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void action(async () => { await monitoringApi.setConfig(id, !config.enabled); })}>{config.enabled ? "Disable monitoring" : "Enable monitoring"}</Button>
        <Button disabled={busy} variant="outline" onClick={() => {
          if (!window.confirm("Generate a new secret? Any existing webhook secret will immediately stop working.")) return;
          void action(async () => { setSecret({ projectId: id, value: (await monitoringApi.rotate(id)).secret }); });
        }}>Generate / rotate secret</Button>
      </div>}
      {secret?.projectId === id && <div role="status"><p>Copy this secret now; it will not be shown again.</p><code className="break-all">{secret.value}</code><Button variant="ghost" onClick={() => setSecret(null)}>Dismiss</Button></div>}
    </section>
    <section className="mt-6 space-y-3">
      <h2 className="font-semibold">Proposals</h2>
      {!items.length && <p>No proposals.</p>}
      {items.map((item) => <article key={item.id} className="space-y-2 rounded border p-4">
        <h3 className="font-semibold">{item.alert.service} — {item.alert.severity} ({item.status})</h3>
        <p>{item.alert.summary}</p>
        <p>Source: {item.alert.source} · Environment: {item.alert.environment} · Observed: {item.alert.observedAt}</p>
        <p>Release: {item.release_id ? `${item.release_version ?? item.release_id} (${item.correlation === "candidate" ? "candidate, not confirmed" : "explicit"})` : "not correlated"}</p>
        {item.run_id && <Link href={`/runs/${item.run_id}`}>View run</Link>}
        {(item.status === "pending" || item.status === "approving") && user.permissions.start_fix && <div className="flex gap-2">
          <Button disabled={busy} onClick={() => {
            if (!window.confirm("Approve this alert and start a normal fix run? It may push a branch if your current role and project policy permit publication.")) return;
            void action(async () => { await monitoringApi.approve(id, item.id); });
          }}>{item.status === "approving" ? "Reconcile approval" : "Approve fix"}</Button>
          <Button disabled={busy} variant="outline" onClick={() => {
            if (!window.confirm("Reject this proposal?")) return;
            void action(async () => { await monitoringApi.reject(id, item.id); });
          }}>Reject</Button>
        </div>}
      </article>)}
    </section>
  </Page>;
}
