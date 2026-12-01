"use client";

import { useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  CircleCheck,
  CircleDashed,
  Code2,
  GitBranch,
  LoaderCircle,
  Search,
  ShieldCheck,
  Ticket,
  UserCheck,
} from "lucide-react";
import { LogoMark } from "./ui";
import { cn } from "@/lib/utils";

type StageState = "done" | "running" | "waiting";

const stages: ReadonlyArray<{
  icon: LucideIcon;
  label: string;
  state: string;
  status: StageState;
  title: string;
  body: string;
}> = [
  {
    icon: Ticket,
    label: "Issue context",
    state: "Captured",
    status: "done",
    title: "Checkout fails after address update",
    body: "Ticket details and acceptance criteria are ready for investigation.",
  },
  {
    icon: Search,
    label: "Investigation",
    state: "Complete",
    status: "done",
    title: "Trace the root cause",
    body: "The agent follows the issue through the relevant parts of the repository.",
  },
  {
    icon: Code2,
    label: "Project checks",
    state: "In progress",
    status: "running",
    title: "Run the checks that matter",
    body: "Build, lint, and regression checks run against the proposed change.",
  },
  {
    icon: UserCheck,
    label: "Human review",
    state: "Your call",
    status: "waiting",
    title: "A branch for your team",
    body: "Inspect the diff, test the branch, and decide whether to open a pull request.",
  },
];

const checks: ReadonlyArray<{ name: string; status: StageState; detail: string }> = [
  { name: "Build", status: "done", detail: "48s" },
  { name: "Lint", status: "done", detail: "12s" },
  { name: "Test", status: "running", detail: "running" },
];

function StatusIcon({ status, className }: { status: StageState; className?: string }) {
  if (status === "done") {
    return <CircleCheck aria-hidden="true" className={cn("size-4 text-success", className)} strokeWidth={2} />;
  }
  if (status === "running") {
    return <LoaderCircle aria-hidden="true" className={cn("size-4 animate-spin text-info", className)} strokeWidth={2} />;
  }
  return <CircleDashed aria-hidden="true" className={cn("size-4 text-muted-foreground", className)} strokeWidth={2} />;
}

export function RunPreview() {
  const [activeStage, setActiveStage] = useState(0);
  const stage = stages[activeStage];
  const ActiveIcon = stage.icon;

  return (
    <div
      className="relative w-full overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-[0_1px_2px_rgba(16,24,40,.04),0_24px_48px_-24px_rgba(16,24,40,.25)]"
      role="group"
      aria-label="Interactive sample run"
    >
      {/* Window chrome */}
      <div className="flex h-10 items-center gap-3 border-b bg-muted/60 px-4">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          <span className="size-2.5 rounded-full bg-foreground/15" />
          <span className="size-2.5 rounded-full bg-foreground/15" />
          <span className="size-2.5 rounded-full bg-foreground/15" />
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <LogoMark size={16} className="rounded-[5px]" />
          <span className="truncate font-medium">SDLC Agent</span>
          <span aria-hidden="true">/</span>
          <span className="truncate font-mono">fix-run-024</span>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border bg-card px-2 py-0.5 font-mono text-[10px] font-medium tracking-wider text-muted-foreground">
          <span className="relative flex size-1.5" aria-hidden="true">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-info opacity-60 motion-reduce:hidden" />
            <span className="relative inline-flex size-1.5 rounded-full bg-info" />
          </span>
          SAMPLE RUN
        </span>
      </div>

      {/* Issue header */}
      <div className="border-b px-5 py-4" aria-live="polite">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1 rounded-md bg-secondary px-1.5 py-0.5 font-mono font-medium text-secondary-foreground">
            <Ticket aria-hidden="true" className="size-3" />
            JIRA / PAY-248
          </span>
          <span className="inline-flex min-w-0 items-center gap-1 font-mono text-muted-foreground">
            <GitBranch aria-hidden="true" className="size-3 shrink-0" />
            <span className="truncate">sdlc/fix-pay-248-address-sync</span>
          </span>
        </div>
        <div className="mt-3 flex items-start gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background text-foreground">
            <ActiveIcon aria-hidden="true" className="size-4" strokeWidth={1.75} />
          </span>
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold tracking-tight text-foreground">{stage.title}</h3>
            <p className="mt-0.5 text-sm leading-relaxed text-pretty text-muted-foreground">{stage.body}</p>
          </div>
        </div>
      </div>

      {/* Steps */}
      <div className="px-3 py-3">
        <div className="flex items-center justify-between px-2 pb-2 font-mono text-[10px] font-medium tracking-wider text-muted-foreground">
          <span>FIX RUN</span>
          <span className="tabular-nums">#024</span>
        </div>
        <ol className="flex flex-col gap-0.5" aria-label="Select a sample run stage">
          {stages.map((item, index) => {
            const active = activeStage === index;
            return (
              <li key={item.label}>
                <button
                  aria-pressed={active}
                  className={cn(
                    "group flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                    active ? "bg-accent text-accent-foreground" : "hover:bg-muted/70",
                  )}
                  onClick={() => setActiveStage(index)}
                  type="button"
                >
                  <StatusIcon status={item.status} />
                  <span className={cn("flex-1 truncate", active ? "font-medium" : "text-foreground/80")}>{item.label}</span>
                  <span
                    className={cn(
                      "shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                      item.status === "done" && "bg-success-soft text-success",
                      item.status === "running" && "bg-info-soft text-info",
                      item.status === "waiting" && "bg-muted text-muted-foreground",
                    )}
                  >
                    {item.state}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {/* Checks */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/40 px-5 py-3">
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Project checks">
          {checks.map((check) => (
            <li key={check.name} className="inline-flex items-center gap-1.5 text-xs">
              <StatusIcon status={check.status} className="size-3.5" />
              <span className="font-medium text-foreground">{check.name}</span>
              <span className="font-mono text-muted-foreground tabular-nums">{check.detail}</span>
            </li>
          ))}
        </ul>
        <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-medium tracking-wider text-muted-foreground">
          <ShieldCheck aria-hidden="true" className="size-3.5" />
          ISOLATED SANDBOX
        </span>
      </div>
    </div>
  );
}
