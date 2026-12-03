"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { qualityApi, type Exception, type Gate, type Kind, type Policy, type Report, type Severity } from "@/lib/quality-api";
import { Page, PageHeader } from "../../../../components/ui";
import { useWorkspace } from "../../../../components/workspace-shell";

const kinds: Kind[] = ["sarif", "coverage", "dependencies"];
const severities: Severity[] = ["critical", "high", "medium", "low", "info"];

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
  const admin = user?.role === "super_admin";
  const canImport = Boolean(user?.permissions.push_branch && (project?.policy.push_roles ?? ["super_admin", "developer"]).includes(user.role));

  const load = useCallback(async () => {
    const [p, r, e] = await Promise.all([qualityApi.policy(id), qualityApi.reports(id), qualityApi.exceptions(id)]);
    setPolicy(p); setLicenses(p.blocked_licenses.join(", ")); setReports(r.items); setExceptions(e.items);
  }, [id]);
  useEffect(() => {
    if (projectFound) {
      void load().catch((e) => setError(e instanceof Error ? e.message : String(e))).finally(() => setLoading(false));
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
    if (!policy || !window.confirm("Save this quality policy? It can change publication gates.")) return;
    await perform(async () => { setPolicy(await qualityApi.savePolicy(id, { ...policy, blocked_licenses: licenses.split(",").map((v) => v.trim()).filter(Boolean) })); setGate(null); });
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
    if (!window.confirm("Create this audited exception for the specified SHA?")) return;
    await perform(async () => {
      await qualityApi.createException(id, { commit_sha: sha, target_type: targetType, target_key: targetKey, reason, expires_at: new Date(expiry).toISOString() });
      setGate(null); await load();
    });
  }

  return <Page>
    <PageHeader title={`${project.name} · quality`} description="Operator-imported reports are not independently verified. No scanner runs or code uploads are performed." actions={<Link href="/projects">Projects</Link>} />
    {error && <p role="alert">{error}</p>}
    {loading ? <p>Loading quality evidence…</p> : policy && <div className="grid gap-6">
      <section>
        <h2>Quality policy</h2>
        <form onSubmit={save} className="grid gap-2">
          <label><input type="checkbox" checked={policy.enabled} disabled={!admin || busy} onChange={(e) => setPolicy({ ...policy, enabled: e.target.checked })} /> Enable quality gates</label>
          <fieldset disabled={!admin || busy}><legend>Required reports</legend>
            {kinds.map((k) => <label key={k} className="mr-4"><input type="checkbox" checked={policy.required_kinds.includes(k)} onChange={(e) => setPolicy({ ...policy, required_kinds: e.target.checked ? [...policy.required_kinds, k] : policy.required_kinds.filter((v) => v !== k) })} /> {k}</label>)}
          </fieldset>
          <fieldset disabled={!admin || busy}><legend>Block severities</legend>
            {severities.map((s) => <label key={s} className="mr-4"><input type="checkbox" checked={policy.blocked_severities.includes(s)} onChange={(e) => setPolicy({ ...policy, blocked_severities: e.target.checked ? [...policy.blocked_severities, s] : policy.blocked_severities.filter((v) => v !== s) })} /> {s}</label>)}
          </fieldset>
          <label>Blocked licenses (comma-separated)<Input disabled={!admin || busy} value={licenses} onChange={(e) => setLicenses(e.target.value)} /></label>
          <label>Minimum coverage percentage (blank disables)<Input type="number" min="0" max="100" step="any" disabled={!admin || busy} value={policy.minimum_coverage ?? ""} onChange={(e) => setPolicy({ ...policy, minimum_coverage: e.target.value === "" ? null : Number(e.target.value) })} /></label>
          {admin && <Button disabled={busy} type="submit">Save policy</Button>}
        </form>
      </section>
      <section>
        <h2>Commit and gate</h2>
        <form onSubmit={evaluate} className="grid gap-2">
          <label>Commit SHA (40 or 64 hex characters)<Input required pattern="([a-fA-F0-9]{40}|[a-fA-F0-9]{64})" value={sha} onChange={(e) => { setSha(e.target.value); setGate(null); }} /></label>
          <Button type="submit" disabled={busy}>Evaluate gate</Button>
        </form>
        {gate && <div><p>Gate: {gate.status}</p><ul>{gate.reasons.map((r) => <li key={r}>{r}</li>)}</ul></div>}
      </section>
      <section>
        <h2>Import evidence</h2>
        <p>Coverage: {`{"percentage": 85}`}. Dependencies: {`{"components":[{"name":"package","licenses":["MIT"],"vulnerabilities":[]}]}`}. Licenses must use SPDX-style identifiers or expressions; unrecognized license names remain unknown. SARIF 2.1 and CycloneDX JSON are supported. SARIF error, warning, note and none map to high, medium, low and info. CycloneDX without vulnerability results cannot satisfy a severity gate.</p>
        {canImport ? <form onSubmit={upload} className="grid gap-2">
          <label>Report kind <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{kinds.map((k) => <option key={k}>{k}</option>)}</select></label>
          <label>Source<Input required maxLength={500} value={source} onChange={(e) => setSource(e.target.value)} /></label>
          <label>Evidence JSON<Textarea required value={payload} onChange={(e) => setPayload(e.target.value)} /></label>
          <Button type="submit" disabled={busy || !sha}>Import report</Button>
        </form> : <p>Import requires project branch-push permission.</p>}
      </section>
      <section><h2>Reports (latest 100)</h2>
        {reports.map((r) => <article key={r.id} className="border p-3">
          <p>{r.kind} · {r.commit_sha} · {r.created_at}</p>
          <p>Source: {r.source} · Recorded by: {r.recorded_by} · {r.provenance} (not verified)</p>
          {r.evidence.coverage !== undefined && <p>Coverage: {r.evidence.coverage}%</p>}
          <ul>{r.evidence.findings.map((f, index) => <li key={index}>{r.id}:{index} — {f.name} · {f.license ?? f.severity}</li>)}</ul>
        </article>)}
      </section>
      <section><h2>Exceptions (latest 100)</h2>
        {admin && <form onSubmit={addException} className="grid gap-2">
          <label>Exception target type <select value={targetType} onChange={(e) => setTargetType(e.target.value as "policy" | "finding")}><option value="policy">policy</option><option value="finding">finding</option></select></label>
          <label>Target key<Input required value={targetKey} onChange={(e) => setTargetKey(e.target.value)} placeholder="coverage, missing:sarif, or report-id:index" /></label>
          <label>Exception reason<Textarea required maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <label>Exception expiry<Input required type="datetime-local" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></label>
          <Button type="submit" disabled={busy || !sha}>Create exception</Button>
        </form>}
        {exceptions.map((e) => <article key={e.id} className="border p-3">
          <p>{e.commit_sha} · {e.target_type}:{e.target_key} · expires {e.expires_at}</p><p>{e.reason} · {e.created_by} {e.revoked_at && `· revoked ${e.revoked_at} by ${e.revoked_by}`}</p>
          {admin && !e.revoked_at && <Button disabled={busy} onClick={() => { if (window.confirm("Revoke this exception?")) void perform(async () => { await qualityApi.revokeException(id, e.id); setGate(null); await load(); }); }}>Revoke exception</Button>}
        </article>)}
      </section>
    </div>}
  </Page>;
}
