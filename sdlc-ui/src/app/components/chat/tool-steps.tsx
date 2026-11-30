"use client";

import { useState } from "react";
import { Check, ChevronRight, X } from "lucide-react";
import type { ChatToolCall, ChatToolEvent } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";

export type ToolStep = Pick<ChatToolEvent, "label" | "summary" | "status"> & { id: string };

export const stepsFromCalls = (calls: ChatToolCall[] = []): ToolStep[] =>
  calls.map((call, index) => ({ id: String(index), label: call.label, summary: call.summary, status: call.ok ? "done" : "error" }));

/** Compact, collapsible list of the tools the agent used for a reply. Open while the agent is working. */
export function ToolSteps({ steps, live = false }: { steps: ToolStep[]; live?: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  if (!steps.length) return null;
  const running = steps.find((step) => step.status === "running");
  const failed = steps.filter((step) => step.status === "error").length;
  const expanded = open ?? live;
  return (
    <Collapsible open={expanded} onOpenChange={setOpen} className="mt-1.5">
      <CollapsibleTrigger className="group/steps flex items-center gap-1.5 rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
        <ChevronRight className={cn("size-3.5 transition-transform", expanded && "rotate-90")} />
        {running ? <><Spinner className="size-3" /> {running.label}…</> : <>Used {steps.length} {steps.length === 1 ? "tool" : "tools"}{failed ? ` · ${failed} failed` : ""}</>}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="mt-1.5 space-y-1 border-l pl-3.5 ml-1.5">
          {steps.map((step) => (
            <li key={step.id} className="flex items-start gap-2 text-xs">
              <span className="mt-px grid size-3.5 shrink-0 place-items-center">
                {step.status === "running" && <Spinner className="size-3 text-muted-foreground" />}
                {step.status === "done" && <Check className="size-3.5 text-success" aria-label="Done" />}
                {step.status === "error" && <X className="size-3.5 text-destructive" aria-label="Failed" />}
              </span>
              <span className="min-w-0">
                <span className="font-medium text-foreground/90">{step.label}</span>
                {step.summary && <span className={cn("ml-1.5 break-words", step.status === "error" ? "text-destructive" : "text-muted-foreground")}>{step.summary}</span>}
              </span>
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
