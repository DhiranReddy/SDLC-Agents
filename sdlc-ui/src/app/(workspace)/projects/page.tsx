"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Cloud,
  FolderPlus,
  GitBranch,
  Info,
  Ticket,
} from "lucide-react";
import { api, type Project } from "@/lib/api";
import { UiIcon } from "../../components/ui-icon";

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api.projects().then(({ items }) => {
      if (active) setProjects(items);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  return (
    <div className="page-stack">
      <div className="page-heading-row"><div><span className="section-overline">YOUR CODEBASES</span><h1>Projects</h1><p>Repositories and the project-specific guardrails the agent follows.</p></div><Link className="button button-dark" href="/onboarding"><UiIcon icon={FolderPlus} size={15} /> Add project</Link></div>
      {error && <div className="form-alert">{error}</div>}
      {loading ? <div className="empty-panel">Loading projects…</div> : projects.length === 0 ? (
        <div className="empty-panel"><span className="empty-icon"><UiIcon icon={FolderPlus} size={18} /></span><strong>Your first project is one step away</strong><p>Connect a GitHub or Azure DevOps repository to set up an agent workspace.</p><Link className="button button-lime" href="/onboarding">Connect a repository <UiIcon icon={ArrowUpRight} size={14} /></Link></div>
      ) : (
        <div className="project-list">
          {projects.map((project) => (
            <article className="project-list-card" key={project.id}>
              <div className="project-list-icon"><UiIcon icon={project.repository.provider === "github" ? GitBranch : Cloud} size={18} /></div>
              <div className="project-list-main"><h2>{project.name}</h2><a href={project.repository.url} target="_blank" rel="noreferrer">{project.repository.owner}/{project.repository.name}<UiIcon icon={ArrowUpRight} size={12} /></a><p>{project.description || "No project description added."}</p></div>
              <div className="project-list-detail"><span>BASE BRANCH</span><strong><UiIcon icon={GitBranch} size={13} /> {project.default_branch}</strong><small>{project.run_config.stack ?? "Stack not detected"}</small></div>
              <div className="project-list-detail"><span>TICKET SYSTEM</span><strong><UiIcon icon={Ticket} size={13} /> {project.ticket_system?.provider === "jira" ? "Jira" : project.ticket_system?.provider === "azure_boards" ? "Azure Boards" : "Not connected"}</strong><small>{project.ticket_system?.project_key ?? "Connect to enable ticket fixes"}</small></div>
            </article>
          ))}
        </div>
      )}
      <div className="info-banner"><span><UiIcon icon={Info} size={16} /></span><p>Each project has its own base branch, toolchain detection and change limits. The agent works on a dedicated branch and never merges.</p></div>
    </div>
  );
}
