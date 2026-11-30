"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  api,
  type Project,
  type RunStatus,
  type RunSummary,
  STATUS_LABELS,
} from "@/lib/api";

function StatusBadge({ status }: { status: RunStatus }) {
  const tone =
    status === "awaiting_approval"
      ? "gate"
      : status === "succeeded"
        ? "ok"
        : status === "failed" || status === "rejected"
          ? "bad"
          : "";
  return <span className={`badge ${tone}`}>{STATUS_LABELS[status]}</span>;
}

export default function RunsPage() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [projectId, setProjectId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [runPage, projectPage] = await Promise.all([
        api.listRuns(),
        api.listProjects(),
      ]);
      setRuns(runPage.items);
      setProjects(projectPage.items);
      setProjectId((current) => current || (projectPage.items[0]?.id ?? ""));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await api.createRun({ project_id: projectId, prompt });
      setPrompt("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <p className="muted">Loading…</p>;

  return (
    <>
      {error && (
        <div className="card">
          <p className="error">{error}</p>
          <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
            Is the API running (<code>make api</code>) and seeded (<code>make seed</code>)?
          </p>
        </div>
      )}

      <h2>New run</h2>
      <form className="card" onSubmit={submit}>
        {projects.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No projects yet. Run <code>make seed</code> to create the demo project.
          </p>
        ) : (
          <>
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              style={{
                marginBottom: 12,
                padding: "10px 12px",
                borderRadius: 8,
                width: "100%",
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {p.full_name}
                </option>
              ))}
            </select>
            <textarea
              placeholder="Describe the change you want. Be specific about the behaviour, not the implementation."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <div className="actions">
              <button
                type="submit"
                className="primary"
                disabled={submitting || prompt.trim().length < 10}
              >
                {submitting ? "Creating…" : "Start run"}
              </button>
              <span className="muted" style={{ fontSize: 13 }}>
                Phase 0 stops at <code>queued</code> — the pipeline lands in Phase 2.
              </span>
            </div>
          </>
        )}
      </form>

      <h2>Runs</h2>
      {runs.length === 0 ? (
        <p className="muted">No runs yet.</p>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Status</th>
                <th>Risk</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <td>
                    <Link href={`/runs/${run.id}`}>{run.title}</Link>
                  </td>
                  <td>
                    <StatusBadge status={run.status} />
                  </td>
                  <td className="muted">{run.analysis_risk ?? "—"}</td>
                  <td className="muted">
                    {new Date(run.created_at).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
