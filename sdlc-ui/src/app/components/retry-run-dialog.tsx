"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

export function RetryRunDialog({ workTitle, isUserRequest, instructions, clarification, requestedChanges, onRetry }: {
  workTitle: string;
  isUserRequest: boolean;
  instructions: string | null;
  clarification?: string;
  requestedChanges?: string;
  onRetry: (instructions: string) => Promise<void>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [guidance, setGuidance] = useState(instructions ?? "");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      await onRetry(guidance);
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) { setOpen(next); if (next) setError(""); } }}>
      <DialogTrigger asChild><Button variant="outline">{requestedChanges ? "Revise changes" : clarification ? "Answer and retry" : "Retry with guidance"}</Button></DialogTrigger>
      <DialogContent showCloseButton={!pending} onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }} onInteractOutside={(event) => { if (pending) event.preventDefault(); }}>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Start a new run for {workTitle}?</DialogTitle>
            <DialogDescription>
              {isUserRequest ? "The agent will use the original request" : "The agent will re-read the ticket"} with your guidance, and may push a branch. A pull request requires a separate action.
              {" "}The original model is retained. This starts a separate branch and never updates an existing PR. Check whether the previous run already pushed a branch.
            </DialogDescription>
          </DialogHeader>
          {clarification && <p className="text-sm whitespace-pre-wrap"><strong>Question:</strong> {clarification}</p>}
          {requestedChanges && <p className="text-sm whitespace-pre-wrap"><strong>Reviewer requested:</strong> {requestedChanges}</p>}
          <div className="space-y-2">
            <label htmlFor={id} className="text-sm font-medium">Guidance for the agent</label>
            <Textarea id={id} value={guidance} onChange={(event) => setGuidance(event.target.value)} maxLength={8000} required={Boolean(clarification)} disabled={pending} placeholder={clarification ? "Answer the question and include any guidance to retain." : "What should the agent try differently?"} />
            <p className="text-xs text-muted-foreground">Previous instructions are included. Edit or add details before starting.</p>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={pending}>{pending && <Spinner data-icon="inline-start" />} Start new run</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
