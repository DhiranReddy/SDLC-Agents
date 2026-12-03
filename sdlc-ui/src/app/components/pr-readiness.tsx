"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { productionApi, type ReadinessSnapshot } from "@/lib/production-api";

export function PrReadiness({ runId, projectId }: { runId: string; projectId: string }) {
  const [snapshot, setSnapshot] = useState<ReadinessSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    setBusy(true); setError(""); setSnapshot(null);
    try { setSnapshot(await productionApi.readiness(runId)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  return <Card>
    <CardHeader>
      <CardTitle>PR readiness</CardTitle>
      <CardDescription>Read-only GitHub CI, reviews and rules for the exact PR head. A snapshot is not permission to merge or deploy; provider rules still apply.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-3">
      <Button variant="outline" disabled={busy} onClick={() => void refresh()}>{busy ? "Checking readiness..." : "Refresh PR readiness"}</Button>
      <Link className="ml-3 text-sm underline" href={`/projects/${projectId}/quality`}>Quality evidence and policy</Link>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {snapshot && <div className="space-y-2 text-sm" aria-live="polite">
        <p className="font-medium">Readiness: {snapshot.status}</p>
        <p className="break-all font-mono">Commit: {snapshot.head_sha}</p>
        <p>Checked: {new Date(snapshot.checked_at).toLocaleString()}. Refresh again after any PR, CI, review or policy change.</p>
        <p>Current-commit approvals: {snapshot.approvals}/{snapshot.required_approvals}. Quality: {snapshot.quality.status}.</p>
        <ul className="list-disc space-y-1 pl-5">{snapshot.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
        <ul className="space-y-1">{snapshot.checks.map((check, index) => <li key={index}>{check.name}: {check.state}</li>)}</ul>
      </div>}
    </CardContent>
  </Card>;
}
