"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Cloud,
  FolderKanban,
  FolderPlus,
  GitBranch,
  ShieldCheck,
  Sparkles,
  Ticket,
  Timer,
} from "lucide-react";
import { api, type Project, type Run } from "@/lib/api";
import { formatStatus } from "@/lib/format";
import { RunStatusIcon, UiIcon } from "../../components/ui-icon";

export default function WorkspacePage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void Promise.all([api.projects(), api.runs()])
      .then(([projectResult, runResult]) => {
        if (!active) return;
        setProjects(projectResult.items);
        setRuns(runResult.items.slice(0, 4));
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const activeRuns = runs.filter((run) =>
    ["queued", "cloning", "preparing", "fixing", "verifying", "pushing", "needs_input"].includes(run.status),
  ).length;

  return (
    <div className="page-stack">
      <section className="welcome-banner">
        <div>
          <div className="eyebrow"><span className="eyebrow-dot" /> YOUR ENGINEERING WORKSPACE</div>
          <h1>Good work starts<br />with a <span>clear next step.</span></h1>
          <p>Bring a ticket into chat. The agent will investigate your code, verify its work, and leave the final call to you.</p>
          <Link className="button button-lime" href="/chat">Open agent chat <UiIcon icon={ArrowRight} size={15} /></Link>
        </div>
        <div className="welcome-decoration" aria-hidden="true"><span><UiIcon icon={Sparkles} size={34} /></span><i /><b /><em /></div>
      </section>

      {error && <div className="form-alert">{error}</div>}
      <section className="metric-grid">
        <article className="metric-card"><span className="metric-glyph"><UiIcon icon={FolderKanban} size={17} /></span><span className="metric-label">CONNECTED PROJECTS</span><strong>{loading ? "—" : projects.length.toString().padStart(2, "0")}</strong><small>Repositories ready for the agent</small></article>
        <article className="metric-card"><span className="metric-glyph metric-glyph-blue"><UiIcon icon={Timer} size={17} /></span><span className="metric-label">RECENT FIX RUNS</span><strong>{loading ? "—" : runs.length.toString().padStart(2, "0")}</strong><small>{activeRuns} {activeRuns === 1 ? "run is" : "runs are"} in progress</small></article>
        <article className="metric-card"><span className="metric-glyph metric-glyph-violet"><UiIcon icon={ShieldCheck} size={17} /></span><span className="metric-label">HUMAN REVIEW</span><strong>100<span className="metric-percent">%</span></strong><small>Your team controls every PR</small></article>
      </section>

      <section className="dashboard-section">
        <div className="section-title-row"><div><span className="section-overline">YOUR CODEBASES</span><h2>Projects</h2></div><Link className="text-link" href="/projects">All projects <UiIcon icon={ArrowRight} size={14} /></Link></div>
        {loading ? <div className="empty-panel">Loading projects…</div> : projects.length === 0 ? (
          <div className="empty-panel"><span className="empty-icon"><UiIcon icon={FolderPlus} size={18} /></span><strong>No projects connected yet</strong><p>Connect a repository to give the agent a place to investigate and test changes.</p><Link className="button button-dark" href="/onboarding">Connect your first project <UiIcon icon={ArrowRight} size={14} /></Link></div>
        ) : (
          <div className="project-card-grid">
            {projects.slice(0, 3).map((project) => (
              <article className="project-card" key={project.id}>
                <div className="project-card-top"><span className="repo-mark"><UiIcon icon={project.repository.provider === "github" ? GitBranch : Cloud} size={17} /></span><span className="project-stack">{project.run_config.stack ?? "Repository"}</span></div>
                <h3>{project.name}</h3>
                <p>{project.repository.owner}/{project.repository.name}</p>
                <div className="project-card-meta"><span><UiIcon icon={GitBranch} size={13} /> {project.default_branch}</span><span><UiIcon icon={Ticket} size={13} /> {project.ticket_system ? `${project.ticket_system.provider === "jira" ? "Jira" : "Azure Boards"} connected` : "Ticket system not connected"}</span></div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="dashboard-section">
        <div className="section-title-row"><div><span className="section-overline">THE LATEST</span><h2>Recent fix runs</h2></div><Link className="text-link" href="/runs">View all <UiIcon icon={ArrowRight} size={14} /></Link></div>
        {loading ? <div className="empty-panel">Loading runs…</div> : runs.length === 0 ? (
          <div className="empty-panel slim-empty">Fix runs will show up here once you ask the agent to work on a ticket.</div>
        ) : (
          <div className="run-list">
            {runs.map((run) => (
              <Link className="run-row" href={`/runs/${run.id}`} key={run.id}>
                <span className={`run-state state-${run.status}`}><RunStatusIcon status={run.status} /></span>
                <span className="run-row-main"><strong>{run.ticket.id} · {run.ticket.title}</strong><small>{run.project_name} <i>·</i> {run.branch ?? "Branch not created yet"}</small></span>
                <span className={`status-pill pill-${run.status}`}>{formatStatus(run.status)}</span>
                <span className="row-arrow"><UiIcon icon={ArrowUpRight} size={15} /></span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
