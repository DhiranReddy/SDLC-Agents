"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { teamReviewApi, type TeamReviewDecision, type TeamReviewState } from "@/lib/team-review-api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";

export function TeamRunReview({
  runId,
  awaitingPush,
  onChange,
}: {
  runId: string;
  awaitingPush: boolean;
  onChange: (review: TeamReviewState | null) => void;
}) {
  const [review, setReview] = useState<TeamReviewState | null>(null);
  const [comment, setComment] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  const load = useCallback(async (background = false) => {
    if (pending.current) return;
    pending.current = true;
    if (!background) setLoading(true);
    setError("");
    if (!background) onChange(null);
    try {
      const current = await teamReviewApi.get(runId);
      setReview(current);
      onChange(current);
    } catch (reason) {
      onChange(null);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }, [runId, onChange]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(true), 15000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function decide(decision: TeamReviewDecision) {
    if (pending.current) return;
    if (!review?.revision) {
      setError("Refresh the review before deciding a revision.");
      return;
    }
    if (decision === "changes_requested" && !comment.trim()) {
      setError("Explain what needs to change before requesting changes.");
      return;
    }
    setSaving(true);
    pending.current = true;
    setError("");
    onChange(null);
    try {
      const current = await teamReviewApi.decide(runId, review.revision, decision, comment.trim());
      setReview(current);
      onChange(current);
      setComment("");
      toast.success(decision === "approved" ? "This revision is approved. Publishing is a separate action." : "Changes requested. The submitter will be notified.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" /> Team review</CardTitle>
        <Button size="sm" variant="outline" disabled={loading || saving} onClick={() => void load()}><RefreshCw /> Refresh review</Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Review the recorded file changes, diff and checks below before approving.
          {awaitingPush ? " A Developer or Superadmin must approve the prepared changes before pushing a branch." : " A Superadmin must approve the published revision before raising a pull request."}
          {" "}Approval does not publish or merge anything, and does not apply to a different revision.
        </p>
        {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
        {loading ? <p role="status" className="text-sm text-muted-foreground">Loading team review...</p> : review && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={review.decision?.decision === "changes_requested" ? "destructive" : "secondary"}>
                {review.decision?.decision === "approved" ? "Approved" : review.decision?.decision === "changes_requested" ? "Changes requested" : "Awaiting review"}
              </Badge>
              {review.revision && <code className="break-all text-xs text-muted-foreground">Revision: {review.revision}</code>}
            </div>
            {review.decision?.comment && <p className="whitespace-pre-wrap text-sm">{review.decision.comment}</p>}
            {review.can_review && review.revision ? (
              <div className="space-y-3">
                <Field>
                  <FieldLabel htmlFor={`review-comment-${runId}`}>Review comment</FieldLabel>
                  <Textarea id={`review-comment-${runId}`} value={comment} onChange={(event) => setComment(event.target.value)} maxLength={4000} disabled={saving} placeholder="Required when requesting changes" />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={saving} onClick={() => void decide("approved")}>{saving && <Spinner />} Approve changes</Button>
                  <Button variant="outline" disabled={saving} onClick={() => void decide("changes_requested")}>Request changes</Button>
                </div>
              </div>
            ) : <p className="text-sm text-muted-foreground">Only an eligible reviewer in this team can decide this review.</p>}
            {review.items.length > 0 && (
              <details className="rounded-lg border p-3 text-sm">
                <summary className="cursor-pointer font-medium">Review history ({review.items.length})</summary>
                <ol className="mt-3 space-y-3">
                  {review.items.map((item, index) => (
                    <li key={item.id ?? `${item.created_at}-${index}`} className="space-y-1 border-t pt-2">
                      <p className="font-medium">{item.decision === "approved" ? "Approved" : "Changes requested"} <time className="font-normal text-muted-foreground" dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time></p>
                      <p className="break-all text-xs text-muted-foreground">Reviewer: {item.reviewer_user_id} · Revision: {item.revision}</p>
                      {item.comment && <p className="whitespace-pre-wrap">{item.comment}</p>}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
