"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type Finding,
  type RunDetail,
  type RunEvent,
  STATUS_LABELS,
} from "@/lib/api";

function DiffSketch({ diff }: { diff: string }) {
  return (
    <pre>
      {diff.split("\n").map((line, i) => {
        const cls = line.startsWith("+")
          ? "add"
          : line.startsWith("-")
            ? "del"
            : line.startsWith("@@")
              ? "hunk"
              : undefined;
        return (
          <span key={i} className={cls}>
            {line}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}

function symbolLabel(finding: Finding): string | null {
  if (!finding.symbol) return null;
  const { kind, class: cls, name } = finding.symbol;
  const qualified = [cls, name].filter(Boolean).join(".");
  return qualified ? `${kind ?? "symbol"} ${qualified}` : null;
}

function FindingCard({
  finding,
  checked,
  onToggle,
  selectable,
}: {
  finding: Finding;
  checked: boolean;
  onToggle: () => void;
  selectable: boolean;
}) {
  const lines =
    finding.line_start && finding.line_end
      ? `:${finding.line_start}–${finding.line_end}`
      : "";

  return (
    <article className="finding">
      <header>
        {selectable && (
          <input
            type="checkbox"
            checked={checked}
            onChange={onToggle}
            aria-label={`Approve change to ${finding.file_path}`}
          />
        )}
        <span className="path">
          {finding.file_path}
          {lines}
        </span>
        <span className="badge">{finding.change_type}</span>
        <span className="badge">risk {finding.risk}</span>
        <span className="badge">confidence {finding.confidence}</span>
      </header>

      <div className="body">
        <dl style={{ margin: 0 }}>
          {symbolLabel(finding) && (
            <>
              <dt>Symbol</dt>
              <dd style={{ fontFamily: "var(--mono)", fontSize: 13 }}>
                {symbolLabel(finding)}
              </dd>
            </>
          )}

          <dt>Why</dt>
          <dd>{finding.rationale}</dd>

          <dt>Proposed change</dt>
          <dd>{finding.proposed_change}</dd>

          {finding.diff_sketch && (
            <>
              <dt>Sketch (not applied)</dt>
              <dd>
                <DiffSketch diff={finding.diff_sketch} />
              </dd>
            </>
          )}

          {finding.blast_radius.length > 0 && (
            <>
              <dt>Also touches</dt>
              <dd style={{ fontFamily: "var(--mono)", fontSize: 12 }}>
                {finding.blast_radius.join(", ")}
              </dd>
            </>
          )}

          {finding.tests_affected.length > 0 && (
            <>
              <dt>Tests affected</dt>
              <dd style={{ fontFamily: "var(--mono)", fontSize: 12 }}>
                {finding.tests_affected.join(", ")}
              </dd>
            </>
          )}
        </dl>
      </div>
    </article>
  );
}

export default function RunPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);

  const [run, setRun] = useState<RunDetail | null>(null);
  const [log, setLog] = useState<RunEvent[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lastSeq = useRef(0);

  const load = useCallback(async () => {
    try {
      const detail = await api.getRun(id);
      setRun(detail);
      // Default to approving everything; reviewers uncheck what they reject.
      if (detail.status === "awaiting_approval") {
        setSelected(new Set(detail.findings.map((f) => f.id)));
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Live progress. Reconnect resumes from the last seq, so nothing is missed.
  useEffect(() => {
    const source = new EventSource(api.streamUrl(id, lastSeq.current));
    source.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as RunEvent;
        lastSeq.current = Math.max(lastSeq.current, parsed.seq);
        setLog((prev) =>
          prev.some((e) => e.seq === parsed.seq) ? prev : [...prev, parsed],
        );
        if (parsed.node === "human_gate" || parsed.node === "control") {
          void load();
        }
      } catch {
        // ignore malformed frames
      }
    };
    source.onerror = () => source.close();
    return () => source.close();
  }, [id, load]);

  async function decide(decision: "approved" | "rejected") {
    if (!run?.analysis_hash) return;
    setBusy(true);
    setError(null);
    try {
      await api.decide(run.id, {
        decision,
        analysis_hash: run.analysis_hash,
        approved_finding_ids: decision === "approved" ? [...selected] : [],
        comment: comment.trim() || undefined,
      });
      setComment("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!run) {
    return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  }

  const atGate = run.status === "awaiting_approval";
  const prompt = String(run.intake_payload.prompt ?? "");

  return (
    <>
      <p className="muted" style={{ fontSize: 13 }}>
        <Link href="/">← All runs</Link>
      </p>

      <h2 style={{ fontSize: 20, marginTop: 8 }}>{run.title}</h2>
      <p>
        <span className={`badge ${atGate ? "gate" : ""}`}>
          {STATUS_LABELS[run.status]}
        </span>{" "}
        {run.analysis_risk && <span className="badge">risk {run.analysis_risk}</span>}{" "}
        {run.analysis_confidence && (
          <span className="badge">confidence {run.analysis_confidence}</span>
        )}
      </p>

      {error && <p className="error">{error}</p>}

      <h2>Request</h2>
      <div className="card">
        <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{prompt}</p>
      </div>

      {run.analysis_summary && (
        <>
          <h2>Analysis</h2>
          <div className="card">
            <p style={{ marginTop: 0 }}>{run.analysis_summary}</p>
            {run.analysis_hash && (
              <p className="hash" style={{ marginBottom: 0 }}>
                analysis_hash {run.analysis_hash}
              </p>
            )}
          </div>
        </>
      )}

      {run.findings.length > 0 && (
        <>
          <h2>
            Proposed changes ({run.findings.length})
            {atGate && (
              <span
                className="muted"
                style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}
              >
                {" "}
                — untick anything you do not want applied
              </span>
            )}
          </h2>

          {run.findings.map((finding) => (
            <FindingCard
              key={finding.id}
              finding={finding}
              selectable={atGate}
              checked={selected.has(finding.id)}
              onToggle={() =>
                setSelected((prev) => {
                  const next = new Set(prev);
                  if (next.has(finding.id)) next.delete(finding.id);
                  else next.add(finding.id);
                  return next;
                })
              }
            />
          ))}
        </>
      )}

      {atGate && (
        <div className="card">
          <textarea
            placeholder="Optional note for the record — required reading if you reject."
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="actions">
            <button
              className="primary"
              disabled={busy || selected.size === 0}
              onClick={() => void decide("approved")}
            >
              Approve {selected.size} of {run.findings.length}
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={() => void decide("rejected")}
            >
              Reject run
            </button>
            <span className="muted" style={{ fontSize: 13 }}>
              Approval binds to this exact analysis.
            </span>
          </div>
        </div>
      )}

      <h2>Progress</h2>
      <div className="card log">
        {log.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No events yet.
          </p>
        ) : (
          log.map((event) => (
            <div key={event.seq} className={`log-line ${event.level}`}>
              <span className="node">{event.node}</span>
              <span className="msg">{event.message}</span>
            </div>
          ))
        )}
      </div>
    </>
  );
}
