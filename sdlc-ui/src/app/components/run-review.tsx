"use client";

import { useState } from "react";
import { api, type Run, type RunDiff } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const criterionLabels = {
  unaddressed: "Unaddressed",
  claimed: "Agent claim only",
  evidence_recorded: "Evidence recorded",
  not_met: "Not met",
} as const;

export function RequirementsReview({ run }: { run: Pick<Run, "requirements_evidence"> }) {
  const evidence = run.requirements_evidence;
  return (
    <Card>
      <CardHeader><CardTitle>Requirements checklist</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Agent claims are not independent proof. File references are checked against the changed files; a passing test command does not prove each criterion.
          This checklist is advisory and does not add a publication gate.
        </p>
        {evidence?.items.length ? (
          <ul className="space-y-3">
            {evidence.items.map((item, index) => (
              <li key={`${index}-${item.criterion}`} className="space-y-2 rounded-lg border p-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 flex-1 whitespace-pre-wrap">{item.criterion}</p>
                  <Badge variant={item.status === "not_met" || item.status === "unaddressed" ? "destructive" : "secondary"}>
                    {criterionLabels[item.status]}
                  </Badge>
                </div>
                {item.explanation && <p className="whitespace-pre-wrap text-muted-foreground">{item.explanation}</p>}
                {item.implementation_paths.length > 0 && <p className="break-all font-mono text-xs">Implementation: {item.implementation_paths.join(", ")}</p>}
                {item.test_paths.length > 0 && <p className="break-all font-mono text-xs">Tests: {item.test_paths.join(", ")}</p>}
                <p className="text-xs text-muted-foreground">Independent test command: {item.test_check.replaceAll("_", " ")}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No acceptance criteria were recorded for this request. Add explicit criteria when starting work.</p>}
        {evidence?.truncated && <Alert><AlertDescription>Only the first 100 criteria are shown. Review the full original request too.</AlertDescription></Alert>}
      </CardContent>
    </Card>
  );
}

export function RunDiffReview({ runId, onLoad }: { runId: string; onLoad?: (result: RunDiff | null) => void }) {
  const [result, setResult] = useState<RunDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    setBusy(true);
    setError("");
    onLoad?.(null);
    try {
      const current = await api.runDiff(runId);
      setResult(current);
      onLoad?.(current);
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <CardTitle>Review code changes</CardTitle>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void load()}>
          {busy ? "Loading diff" : result ? "Refresh diff" : "Load diff"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">A bounded snapshot of the attempted change, not the current remote branch. Check verification results before approving. Binary contents are omitted and recognizable credentials are redacted.</p>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        {result && !result.available && <p className="text-sm text-muted-foreground">No diff snapshot is available yet. Older published runs may not have one.</p>}
        {result?.diff?.truncated && <Alert><AlertDescription>This diff is truncated. Review the complete branch in your source-control provider before approving.</AlertDescription></Alert>}
        {result?.diff?.files.map((file, index) => (
          <details key={`${index}-${file.path}`} className="min-w-0 rounded-lg border">
            <summary className="cursor-pointer break-all px-3 py-2 font-mono text-xs">
              {file.path}{file.previous_path ? ` (from ${file.previous_path})` : ""}{file.binary ? " (binary)" : ""}
            </summary>
            {file.binary ? <p className="px-3 pb-3 text-sm text-muted-foreground">Binary content is not displayed.</p>
              : file.lines.length ? (
                <div className="max-h-[32rem] overflow-auto border-t" tabIndex={0} role="region" aria-label={`Diff for ${file.path}`}>
                  <table className="w-full border-collapse font-mono text-xs" aria-label={`Changed lines in ${file.path}`}>
                    <thead className="sr-only"><tr><th>Old line</th><th>New line</th><th>Change</th><th>Code</th></tr></thead>
                    <tbody>
                      {file.lines.map((line, lineIndex) => (
                        <tr key={lineIndex} className={cn(
                          line.kind === "added" && "bg-success/10",
                          line.kind === "removed" && "bg-destructive/10",
                          line.kind === "hunk" && "bg-muted text-muted-foreground",
                        )}>
                          <td className="w-10 select-none px-2 text-right align-top text-muted-foreground">{line.old_line}</td>
                          <td className="w-10 select-none px-2 text-right align-top text-muted-foreground">{line.new_line}</td>
                          <td className="w-5 select-none px-1 align-top"><span className="sr-only">{line.kind}</span>{line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}</td>
                          <td className="px-2 align-top whitespace-pre">{line.text}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="px-3 pb-3 text-sm text-muted-foreground">Metadata-only change or no text lines in this snapshot.</p>}
          </details>
        ))}
      </CardContent>
    </Card>
  );
}
