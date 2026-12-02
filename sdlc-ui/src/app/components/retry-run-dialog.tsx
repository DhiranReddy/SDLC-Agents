"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

export function RetryRunDialog({ workTitle, isUserRequest, instructions, onRetry }: {
  workTitle: string;
  isUserRequest: boolean;
  instructions: string | null;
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
      <DialogTrigger asChild><Button variant="outline">Retry with guidance</Button></DialogTrigger>
      <DialogContent showCloseButton={!pending} onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }} onInteractOutside={(event) => { if (pending) event.preventDefault(); }}>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Start a new run for {workTitle}?</DialogTitle>
            <DialogDescription>
              {isUserRequest ? "The agent will use the original request" : "The agent will re-read the ticket"} with your guidance, and may push a branch. A pull request requires a separate action.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label htmlFor={id} className="text-sm font-medium">Guidance for the agent</label>
            <Textarea id={id} value={guidance} onChange={(event) => setGuidance(event.target.value)} maxLength={8000} disabled={pending} placeholder="What should the agent try differently?" />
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
