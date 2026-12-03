"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { intelligenceApi, type RepositoryIntelligence } from "@/lib/intelligence-api";

export function RepoIntelligence({ runId }: { runId: string }) {
  return <RepoIntelligenceSearch key={runId} runId={runId} />;
}

function RepoIntelligenceSearch({ runId }: { runId: string }) {
  const [query, setQuery] = useState("");
  const [commit, setCommit] = useState("");
  const [result, setResult] = useState<RepositoryIntelligence | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function search() {
    setBusy(true); setError(""); setResult(null);
    try { setResult(await intelligenceApi.search(runId, query.trim(), commit.trim() || undefined)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }
  return <Card>
    <CardHeader>
      <CardTitle>Repository intelligence</CardTitle>
      <CardDescription>Search the captured commit using lexical file and code matches. Suggestions are advisory, not a dependency graph or proof of coverage.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-3">
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <label className="block text-sm">Search query
          <input className="mt-1 block w-full rounded border bg-background p-2" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={200} required />
        </label>
        <label className="block text-sm">Commit SHA (optional; defaults to latest capture)
          <input className="mt-1 block w-full rounded border bg-background p-2 font-mono" value={commit} onChange={(event) => setCommit(event.target.value)} maxLength={64} />
        </label>
        <Button type="submit" disabled={busy || !query.trim()}>{busy ? "Searching..." : error ? "Retry search" : "Search repository"}</Button>
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {result && <div className="space-y-3 text-sm" aria-live="polite">
        <p className="break-all font-mono">Source commit: {result.commit_sha}</p>
        <p>Captured: {new Date(result.indexed_at).toLocaleString()}. {result.excluded_count} files excluded by safety filters.</p>
        {result.truncated && <div role="status"><p>Index truncated; results may be incomplete.</p><ul>{result.truncation_reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></div>}
        {result.results_truncated && <p>Search results truncated.</p>}
        {result.suggestions_truncated && <p>Test suggestions truncated.</p>}
        <p>{result.advisory}</p>
        <div><h3 className="font-medium">Matches</h3>
          {result.matches.length === 0 ? <p>No matches in the captured index.</p> : <ul className="space-y-2">{result.matches.map((match) =>
            <li key={match.path}><span className="break-all font-mono">{match.path}{match.line !== null ? `:${match.line}` : ""}</span>{match.excerpt !== null && <pre className="overflow-auto whitespace-pre-wrap">{match.excerpt}</pre>}</li>)}</ul>}
        </div>
        <div><h3 className="font-medium">Possibly affected components</h3><ul>{result.affected_components.map((item) => <li key={item.path}>{item.path} — {item.reason}</li>)}</ul></div>
        <div><h3 className="font-medium">Advisory relevant tests</h3><ul>{result.relevant_tests.map((item) => <li key={item.path}>{item.path} — {item.reason}</li>)}</ul>{result.relevant_tests.length === 0 && <p>No suggestions; choose tests independently.</p>}</div>
      </div>}
    </CardContent>
  </Card>;
}
