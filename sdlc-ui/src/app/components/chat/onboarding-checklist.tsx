import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import type { Project } from "@/lib/api";

type SetupProject = Pick<Project, "id" | "ticket_system">;

export function OnboardingChecklist({ projects, hasRun }: { projects: SetupProject[]; hasRun: boolean }) {
  const hasRepository = projects.length > 0;
  const hasTracker = projects.some((project) => project.ticket_system !== null);
  if (hasRepository && hasTracker && hasRun) return null;

  const steps = [
    { label: "Connect a repository", done: hasRepository, href: "/onboarding" },
    {
      label: "Link a ticket system",
      done: hasTracker,
      href: hasRepository ? `/onboarding?step=2&project_id=${encodeURIComponent(projects[0].id)}` : "/onboarding",
    },
    { label: "Start your first fix", done: hasRun, href: "/chat" },
  ];

  return (
    <section aria-label="Getting started" className="mt-7 w-full rounded-xl border bg-card p-4 text-left shadow-xs">
      <p className="text-sm font-semibold">Get started</p>
      <p className="mt-1 text-xs text-muted-foreground">Connect your tools, then bring a ticket to chat.</p>
      <ol className="mt-3 space-y-2">
        {steps.map((step) => (
          <li key={step.label} className="flex items-center gap-2 text-sm">
            {step.done
              ? <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
              : <Circle className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
            {step.done ? <span>{step.label} <span className="sr-only">complete</span></span>
              : <Link className="underline-offset-4 hover:underline" href={step.href}>{step.label}</Link>}
          </li>
        ))}
      </ol>
    </section>
  );
}
