"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, ArrowUpRight, Workflow } from "lucide-react";
import { api, type Run } from "@/lib/api";
import { formatStatus } from "@/lib/format";
import { RunStatusIcon, UiIcon } from "../../components/ui-icon";

export default function RunsPage() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api.runs().then(({ items }) => {
      if (active) setRuns(items);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  return (
    <div className="page-stack">
      <div className="page-heading-row"><div><span className="section-overline">THE WORK IN MOTION</span><h1>Fix runs</h1><p>Follow each ticket from investigation to a branch ready for your review.</p></div><Link className="button button-lime" href="/chat">Start from chat <UiIcon icon={ArrowRight} size={15} /></Link></div>
      {error && <div className="form-alert">{error}</div>}
      {loading ? <div className="empty-panel">Loading fix runs…</div> : runs.length === 0 ? <div className="empty-panel"><span className="empty-icon"><UiIcon icon={Workflow} size={18} /></span><strong>No runs yet</strong><p>Start a conversation and share a ticket ID to create your first fix run.</p><Link className="button button-dark" href="/chat">Open agent chat <UiIcon icon={ArrowRight} size={14} /></Link></div> : (
        <div className="run-list run-list-page">
          {runs.map((run) => (
            <Link className="run-row" href={`/runs/${run.id}`} key={run.id}>
              <span className={`run-state state-${run.status}`}><RunStatusIcon status={run.status} /></span>
              <span className="run-row-main"><strong>{run.ticket.id} · {run.ticket.title}</strong><small>{run.project_name} <i>·</i> {run.branch ?? `From ${run.base_branch}`}</small></span>
              <span className={`status-pill pill-${run.status}`}>{formatStatus(run.status)}</span>
              <span className="run-date">{new Date(run.created_at).toLocaleDateString()}</span>
              <span className="row-arrow"><UiIcon icon={ArrowUpRight} size={15} /></span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
