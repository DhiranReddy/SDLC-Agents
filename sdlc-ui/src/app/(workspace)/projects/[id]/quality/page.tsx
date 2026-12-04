"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ActionConfirmation, type PendingAction } from "../../../../components/action-confirmation";
import { ProjectSectionNav } from "../../../../components/project-section-nav";
import { qualityApi, type Exception, type Gate, type Kind, type Policy, type Report, type Severity } from "@/lib/quality-api";
import { Page, PageHeader, StatusBadge } from "../../../../components/ui";
import { useWorkspace } from "../../../../components/workspace-shell";

const kinds: Kind[] = ["sarif", "coverage", "dependencies"];
const severities: Severity[] = ["critical", "high", "medium", "low", "info"];
const selectClass = "h-9 w-full min-w-0 rounded-lg border bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring";

export default function QualityPage() {
  const { id } = useParams<{ id: string }>();
  const { projects, user, workspaceReady } = useWorkspace();
  const project = projects.find((p) => p.id === id);
  const projectFound = Boolean(project);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [licenses, setLicenses] = useState("");
  const [reports, setReports] = useState<Report[]>([]);
  const [exceptions, setExceptions] = useState<Exception[]>([]);
  const [sha, setSha] = useState("");
  const [kind, setKind] = useState<Kind>("sarif");
  const [source, setSource] = useState("");
  const [payload, setPayload] = useState("");
  const [gate, setGate] = useState<Gate | null>(null);
  const [targetType, setTargetType] = useState<"policy" | "finding">("policy");
  const [targetKey, setTargetKey] = useState("");
  const [reason, setReason] = useState("");
  const [expiry, setExpiry] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<PendingAction | null>(null);
  const admin = user?.role === "super_admin";
  const canImport = Boolean(user?.permissions.push_branch && (project?.policy.push_roles ?? ["super_admin", "developer"]).includes(user.role));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [p, r, e] = await Promise.all([qualityApi.policy(id), qualityApi.reports(id), qualityApi.exceptions(id)]);
      setPolicy(p); setLicenses(p.blocked_licenses.join(", ")); setReports(r.items); setExceptions(e.items);
    } finally { setLoading(false); }
  }, [id]);
  useEffect(() => {
    if (projectFound) {
      void load().catch((e) => setError(e instanceof Error ? e.message : String(e)));
    }
  }, [projectFound, load]);
  async function perform(action: () => Promise<void>) {
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  if (!project) return <Page><PageHeader title={workspaceReady ? "Project not found" : "Loading project…"} /></Page>;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!policy) return;
    setConfirmation({ title: "Save quality policy?", description: "These settings can change publication gates. Existing branch and delivery permissions are unchanged.", label: "Confirm policy",
      run: () => perform(async () => { setPolicy(await qualityApi.savePolicy(id, { ...policy, blocked_licenses: licenses.split(",").map((v) => v.trim()).filter(Boolean) })); setGate(null); }) });
  }
  async function upload(event: FormEvent) {
    event.preventDefault();
    await perform(async () => {
      await qualityApi.importReport(id, { commit_sha: sha, kind, source, payload: JSON.parse(payload) });
      setGate(null); await load();
    });
  }
  async function evaluate(event: FormEvent) {
    event.preventDefault();
    setGate(null);
    await perform(async () => setGate(await qualityApi.gate(id, sha)));
  }
  async function addException(event: FormEvent) {
    event.preventDefault();
    setConfirmation({ title: "Create quality exception?", description: `Create an audited ${targetType} exception for commit ${sha}? It expires at the selected time.`, label: "Confirm exception", run: () => perform(async () => {
      await qualityApi.createException(id, { commit_sha: sha, target_type: targetType, target_key: targetKey, reason, expires_at: new Date(expiry).toISOString() });
      setGate(null); await load();
    }) });
  }

  return <Page>
    <PageHeader eyebrow="Project controls" title={`${project.name} · quality`} description="Review publication gates and imported evidence. Reports are operator-provided, not independently verified." actions={<Button asChild variant="outline"><Link href="/projects">Projects</Link></Button>} />
    <ProjectSectionNav projectId={id} active="quality" />
    {error && <Alert variant="destructive"><AlertDescription>{error} <Button size="sm" variant="link" disabled={busy} onClick={() => void perform(load)}>Retry loading evidence</Button></AlertDescription></Alert>}
    {loading ? <div role="status" aria-label="Loading quality evidence" className="grid gap-4 sm:grid-cols-2"><Skeleton className="h-64" /><Skeleton className="h-64" /></div> : policy && <>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card><CardHeader><CardTitle><h2>Quality policy</h2></CardTitle><CardDescription>Configure required reports and publication thresholds. Only Super admins can change this policy.</CardDescription></CardHeader>
          <CardContent><form onSubmit={save} className="grid gap-4">
            <label className="flex items-center gap-2 font-medium"><input type="checkbox" className="accent-primary" checked={policy.enabled} disabled={!admin || busy} onChange={(e) => setPolicy({ ...policy, enabled: e.target.checked })} /> Enable quality gates</label>
            <fieldset disabled={!admin || busy}><legend className="mb-2 font-medium">Required reports</legend><div className="flex flex-wrap gap-3">
              {kinds.map((k) => <label key={k} className="flex items-center gap-2"><input type="checkbox" className="accent-primary" checked={policy.required_kinds.includes(k)} onChange={(e) => setPolicy({ ...policy, required_kinds: e.target.checked ? [...policy.required_kinds, k] : policy.required_kinds.filter((v) => v !== k) })} /> {k}</label>)}
            </div></fieldset>
            <fieldset disabled={!admin || busy}><legend className="mb-2 font-medium">Block severities</legend><div className="flex flex-wrap gap-3">
              {severities.map((s) => <label key={s} className="flex items-center gap-2 capitalize"><input type="checkbox" className="accent-primary" checked={policy.blocked_severities.includes(s)} onChange={(e) => setPolicy({ ...policy, blocked_severities: e.target.checked ? [...policy.blocked_severities, s] : policy.blocked_severities.filter((v) => v !== s) })} /> {s}</label>)}
            </div></fieldset>
            <label className="grid gap-2">Blocked licenses (comma-separated)<Input disabled={!admin || busy} value={licenses} onChange={(e) => setLicenses(e.target.value)} /></label>
            <label className="grid gap-2">Minimum coverage percentage (blank disables)<Input type="number" min="0" max="100" step="any" disabled={!admin || busy} value={policy.minimum_coverage ?? ""} onChange={(e) => setPolicy({ ...policy, minimum_coverage: e.target.value === "" ? null : Number(e.target.value) })} /></label>
            {admin && <Button className="w-fit" disabled={busy} type="submit">Save policy</Button>}
          </form></CardContent>
        </Card>
        <Card><CardHeader><CardTitle><h2>Commit and gate</h2></CardTitle><CardDescription>Choose an exact commit before evaluating evidence, importing reports or creating an exception.</CardDescription></CardHeader>
          <CardContent className="space-y-4"><form onSubmit={evaluate} className="grid gap-3">
            <label className="grid gap-2">Commit SHA (40 or 64 hex characters)<Input className="font-mono" required pattern="([a-fA-F0-9]{40}|[a-fA-F0-9]{64})" value={sha} onChange={(e) => { setSha(e.target.value); setGate(null); }} /></label>
            <Button className="w-fit" type="submit" disabled={busy}>Evaluate gate</Button>
          </form>
          {gate ? <div role="status" className="space-y-2 rounded-lg border p-3"><StatusBadge tone={gate.status === "passed" ? "success" : gate.status === "failed" ? "danger" : "neutral"}>Gate: {gate.status.replaceAll("_", " ")}</StatusBadge><ul className="list-disc space-y-1 pl-4 text-sm">{gate.reasons.map((r) => <li key={r}>{r}</li>)}</ul></div> : <p className="text-sm text-muted-foreground">No gate evaluation for this selection yet.</p>}
          </CardContent>
        </Card>
      </div>
      <Card><CardHeader><CardTitle><h2>Reports (latest 100)</h2></CardTitle><CardDescription>Imported coverage, static analysis and dependency evidence for exact commits.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          {!reports.length && <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">No evidence reports yet. Import a CI report under Advanced when you have a commit selected.</p>}
          {reports.map((r) => <article key={r.id} className="space-y-2 rounded-lg border p-3">
            <p className="font-medium">{r.kind} <StatusBadge>Operator imported</StatusBadge></p><code className="block break-all text-xs">{r.commit_sha}</code>
            <p className="text-xs text-muted-foreground">Source: {r.source} · Recorded by: {r.recorded_by} · {new Date(r.created_at).toLocaleString()} · not verified</p>
            {r.evidence.coverage !== undefined && <p>Coverage: {r.evidence.coverage}%</p>}
            <ul className="space-y-1 text-sm">{r.evidence.findings.map((f, index) => <li key={index}>{r.id}:{index} — {f.name} · {f.license ?? f.severity}</li>)}</ul>
          </article>)}
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Advanced: import evidence</summary>
            <p className="my-3 text-xs text-muted-foreground">Supports SARIF 2.1 and CycloneDX JSON. Coverage: {`{"percentage":85}`}. Dependencies: {`{"components":[{"name":"package","licenses":["MIT"],"vulnerabilities":[]}]}`}. Use SPDX-style license identifiers. Unknown licenses remain unknown. SARIF error/warning/note/none map to high/medium/low/info. CycloneDX without vulnerability results cannot satisfy a severity gate. No scanner runs or code uploads are performed.</p>
            {canImport ? <form onSubmit={upload} className="grid gap-3">
              <label className="grid gap-2">Report kind<select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{kinds.map((k) => <option key={k}>{k}</option>)}</select></label>
              <label className="grid gap-2">Source<Input required maxLength={500} value={source} onChange={(e) => setSource(e.target.value)} /></label>
              <label className="grid gap-2">Evidence JSON<Textarea className="font-mono text-xs" rows={6} required value={payload} onChange={(e) => setPayload(e.target.value)} /></label>
              <Button className="w-fit" type="submit" disabled={busy || !sha}>Import report</Button>
            </form> : <p>Import requires project branch-push permission.</p>}
          </details>
        </CardContent>
      </Card>
      <Card><CardHeader><CardTitle><h2>Exceptions (latest 100)</h2></CardTitle><CardDescription>Audited, commit-specific exceptions with explicit expiry. Creating or revoking one requires confirmation.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          {admin && <form onSubmit={addException} className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-2">Exception target type<select className={selectClass} value={targetType} onChange={(e) => setTargetType(e.target.value as "policy" | "finding")}><option value="policy">policy</option><option value="finding">finding</option></select></label>
            <label className="grid gap-2">Target key<Input required value={targetKey} onChange={(e) => setTargetKey(e.target.value)} placeholder="coverage, missing:sarif, or report-id:index" /></label>
            <label className="grid gap-2 sm:col-span-2">Exception reason<Textarea required maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            <label className="grid gap-2">Exception expiry<Input required type="datetime-local" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></label>
            <div className="flex items-end"><Button type="submit" disabled={busy || !sha}>Create exception</Button></div>
          </form>}
          {!exceptions.length && <p className="text-sm text-muted-foreground">No quality exceptions recorded.</p>}
          {exceptions.map((e) => <article key={e.id} className="space-y-2 rounded-lg border p-3">
            <p className="font-medium">{e.target_type}: {e.target_key} <StatusBadge>{e.revoked_at ? "Revoked" : new Date(e.expires_at).getTime() <= Date.now() ? "Expired" : "Active"}</StatusBadge></p>
            <code className="block break-all text-xs">{e.commit_sha}</code><p className="text-sm">{e.reason}</p>
            <p className="text-xs text-muted-foreground">Expires {new Date(e.expires_at).toLocaleString()} · {e.created_by} {e.revoked_at && `· revoked ${e.revoked_at} by ${e.revoked_by}`}</p>
            {admin && !e.revoked_at && <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmation({ title: "Revoke quality exception?", description: "The exception will no longer satisfy future gate evaluations. Its audit history is retained.", label: "Confirm revocation", destructive: true, run: () => perform(async () => { await qualityApi.revokeException(id, e.id); setGate(null); await load(); }) })}>Revoke exception</Button>}
          </article>)}
        </CardContent>
      </Card>
    </>}
    <ActionConfirmation action={confirmation} busy={busy} onClose={() => setConfirmation(null)} />
  </Page>;
}
