"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  CircleCheck,
  CircleDot,
  CircleX,
  GitBranch,
  FolderKanban,
  Ticket,
} from "lucide-react";
import { api, type ChatProgress, type Run } from "@/lib/api";
import { formatStatus } from "@/lib/format";
import { RunStatusIcon, UiIcon } from "../../../components/ui-icon";

export default function RunDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params.id;
  const [run, setRun] = useState<Run | null>(null);
  const [events, setEvents] = useState<ChatProgress[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [detail, timeline] = await Promise.all([api.run(id), api.runEvents(id)]);
      setRun(detail);
      setEvents(timeline.items);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(interval);
  }, [load]);

  async function act(action: "cancel" | "pr") {
    setBusy(true);
    setError("");
    try {
      if (action === "cancel") await api.cancelRun(id);
      else await api.raisePullRequest(id);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div className="empty-panel">Loading run…</div>;
  if (!run) return <div className="page-stack"><div className="form-alert">{error || "Run not found."}</div><Link className="text-link" href="/runs"><UiIcon icon={ArrowLeft} size={14} /> Back to runs</Link></div>;

  const canCancel = ["queued", "cloning", "preparing", "fixing", "verifying", "pushing"].includes(run.status);

  return (
    <div className="page-stack">
      <div className="run-detail-back"><Link className="text-link" href="/runs"><UiIcon icon={ArrowLeft} size={14} /> All runs</Link></div>
      {error && <div className="form-alert">{error}</div>}
      <div className="run-detail-heading"><div><span className="section-overline">{run.project_name} · {run.ticket.id}</span><h1>{run.ticket.title}</h1><span className={`status-pill pill-${run.status}`}><RunStatusIcon status={run.status} size={13} /> {formatStatus(run.status)}</span></div><div className="run-detail-actions">{canCancel && <button className="button button-outline" disabled={busy} onClick={() => void act("cancel")}>Cancel run</button>}{run.status === "ready_for_test" && <button className="button button-lime" disabled={busy} onClick={() => void act("pr")}>Raise pull request <UiIcon icon={ArrowUpRight} size={14} /></button>}</div></div>
      <div className="run-detail-grid">
        <section className="run-detail-main">
          <article className="detail-card"><span className="section-overline">WHAT THE AGENT FOUND</span><h2>{run.summary ?? "The agent is working on this fix."}</h2>{run.root_cause && <p>{run.root_cause}</p>}{run.ticket.acceptance_criteria && <div className="criteria-block"><span>ACCEPTANCE CRITERIA</span><p>{run.ticket.acceptance_criteria}</p></div>}</article>
          <article className="detail-card"><div className="section-title-row"><div><span className="section-overline">INDEPENDENT VERIFICATION</span><h2>Checks</h2></div><span className="subtle-count">{run.check_results.length} recorded</span></div>{run.check_results.length ? <div className="check-list">{run.check_results.map((check) => <div className="check-row" key={check.name}><span className={check.status === "passed" ? "check-status passed" : check.status === "failed" ? "check-status failed" : "check-status"}><CheckStatusIcon status={check.status} /></span><strong>{check.name.replaceAll("_", " ")}</strong><span>{check.status}</span></div>)}</div> : <p className="muted-copy">Checks will appear here as the run progresses.</p>}</article>
          {run.test_instructions && <article className="detail-card"><span className="section-overline">YOUR TURN</span><h2>Test the branch</h2><pre className="test-instructions">{run.test_instructions}</pre>{run.branch && <p className="branch-line"><UiIcon icon={GitBranch} size={13} /> Branch <code>{run.branch}</code></p>}</article>}
        </section>
        <aside className="run-detail-side">
          <article className="detail-card"><span className="section-overline">RUN DETAILS</span><div className="detail-pair"><span><FolderKanban size={13} aria-hidden="true" /> Project</span><strong>{run.project_name}</strong></div><div className="detail-pair"><span><GitBranch size={13} aria-hidden="true" /> Base branch</span><code>{run.base_branch}</code></div><div className="detail-pair"><span><GitBranch size={13} aria-hidden="true" /> Fix branch</span><code>{run.branch ?? "Not created"}</code></div><div className="detail-pair"><span><Ticket size={13} aria-hidden="true" /> Ticket</span><strong>{run.ticket.id}</strong></div><div className="detail-pair"><span>Started</span><strong>{run.started_at ? new Date(run.started_at).toLocaleString() : "Queued"}</strong></div>{run.pr_url && <a className="button button-outline full-button" href={run.pr_url} target="_blank" rel="noreferrer">Open pull request <UiIcon icon={ArrowUpRight} size={14} /></a>}</article>
          <article className="detail-card"><span className="section-overline">ACTIVITY</span><div className="activity-list">{events.length ? events.map((event) => <div className="activity-event" key={event.id}><i /><div><strong>{event.step.replaceAll("_", " ")}</strong><p>{event.message}</p><small>{new Date(event.created_at).toLocaleTimeString()}</small></div></div>) : <p className="muted-copy">No activity recorded yet.</p>}</div></article>
        </aside>
      </div>
    </div>
  );
}

function CheckStatusIcon({ status }: { status: string }) {
  if (status === "passed") return <UiIcon icon={CircleCheck} size={13} />;
  if (status === "failed") return <UiIcon icon={CircleX} size={13} />;
  return <UiIcon icon={CircleDot} size={13} />;
}
