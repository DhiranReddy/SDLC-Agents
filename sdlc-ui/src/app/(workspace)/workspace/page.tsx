"use client";

import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  CircleCheck,
  Cloud,
  FolderGit2,
  FolderKanban,
  FolderPlus,
  GitBranch,
  LoaderCircle,
  MessageCircleQuestion,
  Sparkles,
  Ticket,
  Workflow,
} from "lucide-react";
import { providerName, shortAge } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { GitHubMark } from "../../components/brand-marks";
import { EmptyBlock, Eyebrow, IconTile, isActiveRun, Page, RunBadge, StatCard, runTone } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";
import { WorkspaceReadiness } from "../../components/workspace-readiness";

export default function OverviewPage() {
  const { user, projects, runs } = useWorkspace();
  const canOnboard = user.permissions.onboard_projects;
  const active = runs.filter((run) => isActiveRun(run.status)).length;
  const ready = runs.filter((run) => run.status === "ready_for_test").length;
  const needsInput = runs.filter((run) => run.status === "needs_input").length;
  const prepared = runs.filter((run) => run.status === "prepared").length;
  const hasProjects = projects.length > 0;
  const waiting = ready + needsInput + (user.permissions.push_branch ? prepared : 0);

  return (
    <Page>
      <section className="relative isolate overflow-hidden rounded-2xl bg-brand px-6 py-8 text-white shadow-sm animate-fade-up md:px-10 md:py-10">
        <div className="relative z-10 max-w-xl space-y-4">
          <Eyebrow className="text-white/60">Your engineering workspace</Eyebrow>
          {hasProjects
            ? <h1 className="text-3xl leading-[1.1] font-semibold tracking-tight text-balance md:text-4xl">Good work starts<br />with a <span className="text-highlight">clear next step.</span></h1>
            : canOnboard
              ? <h1 className="text-3xl leading-[1.1] font-semibold tracking-tight text-balance md:text-4xl">Connect a repository<br />to <span className="text-highlight">get started.</span></h1>
              : <h1 className="text-3xl leading-[1.1] font-semibold tracking-tight text-balance md:text-4xl">No projects<br /><span className="text-highlight">in this team yet.</span></h1>}
          <p className="max-w-lg text-[15px] text-pretty text-white/70">
            {!hasProjects
              ? canOnboard ? "Pick your GitHub or Azure DevOps repositories — public or private. It takes about a minute." : "Ask a Super admin to onboard projects. You can still chat with the agent meanwhile."
              : waiting > 0
                ? `${waiting} ${waiting === 1 ? "run is" : "runs are"} waiting on you. Review the branch, then decide whether to raise a pull request.`
                : "Bring a ticket into chat. The agent investigates your code, verifies its work on a separate branch, and leaves the final call to you."}
          </p>
          <Button asChild size="lg" className="bg-white text-[#202729] hover:bg-white/90">
            {hasProjects || !canOnboard
              ? <Link href="/chat">Open agent chat <ArrowRight data-icon="inline-end" /></Link>
              : <Link href="/onboarding?step=1">Onboard projects <ArrowRight data-icon="inline-end" /></Link>}
          </Button>
        </div>
        <div aria-hidden="true" className="pointer-events-none absolute top-1/2 right-[-60px] hidden -translate-y-1/2 md:block">
          <div className="relative grid size-[320px] place-items-center">
            <span className="absolute inset-0 rounded-full border border-white/10" />
            <span className="absolute inset-10 rounded-full border border-white/10" />
            <span className="absolute inset-20 rounded-full border border-white/15" />
            <span className="grid size-16 place-items-center rounded-2xl bg-white/10 text-highlight ring-1 ring-white/15 backdrop-blur-sm">
              <Sparkles className="size-7" />
            </span>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard icon={FolderKanban} tone="brand" label="Projects" value={projects.length} hint={`${projects.filter((project) => project.ticket_system).length} with a ticket system`} href="/projects" />
        <StatCard icon={LoaderCircle} tone="info" label="In progress" value={active} hint="Fix runs being worked on" href="/runs?status=active" />
        <StatCard icon={MessageCircleQuestion} tone="warning" label="Needs your input" value={needsInput} hint="The agent asked a question" href="/runs?status=needs_input" />
        <StatCard icon={CircleCheck} tone="success" label="Ready to test" value={ready} hint="Branches waiting for review" href="/runs?status=ready_for_test" />
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card className="gap-0 pb-0">
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2"><Workflow className="size-4 text-muted-foreground" /> Recent fix runs</CardTitle>
            <CardAction>
              <Button asChild variant="ghost" size="sm"><Link href="/runs">View all <ArrowRight data-icon="inline-end" /></Link></Button>
            </CardAction>
          </CardHeader>
          {runs.length === 0 ? (
            <CardContent className="py-4">
              <EmptyBlock icon={Workflow} title="No fix runs yet" action={<Button asChild size="sm"><Link href="/chat">Start from chat <ArrowRight data-icon="inline-end" /></Link></Button>}>
                Share a ticket ID in chat and the agent will start a run.
              </EmptyBlock>
            </CardContent>
          ) : (
            <ul className="divide-y">
              {runs.slice(0, 6).map((run) => (
                <li key={run.id}>
                  <Link href={`/runs/${run.id}`} className="flex items-center gap-3 px-4 py-3 transition-colors outline-none hover:bg-muted/60 focus-visible:bg-muted/60">
                    <IconTile icon={Ticket} tone={runTone(run.status)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{run.ticket.id} · {run.ticket.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">{run.project_name} · <span className="font-mono">{run.branch ?? `from ${run.base_branch}`}</span></span>
                    </span>
                    <RunBadge status={run.status} className="hidden sm:inline-flex" />
                    <span className="shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">{shortAge(run.created_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="gap-0 pb-0">
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2"><FolderGit2 className="size-4 text-muted-foreground" /> Projects</CardTitle>
            <CardAction>
              <Button asChild variant="ghost" size="sm"><Link href="/projects">Manage <ArrowRight data-icon="inline-end" /></Link></Button>
            </CardAction>
          </CardHeader>
          {!hasProjects ? (
            <CardContent className="py-4">
              <EmptyBlock icon={FolderPlus} title="No projects yet" action={canOnboard && <Button asChild size="sm"><Link href="/onboarding?step=1">Onboard projects <ArrowUpRight data-icon="inline-end" /></Link></Button>}>
                {canOnboard ? "Pick your GitHub or Azure DevOps repositories." : "Ask a Super admin to onboard projects."}
              </EmptyBlock>
            </CardContent>
          ) : (
            <ul className="divide-y">
              {projects.slice(0, 6).map((project) => (
                <li key={project.id} className="flex items-center gap-3 px-4 py-3">
                  <IconTile tone="brand">{project.repository.provider === "github" ? <GitHubMark width={16} height={16} /> : <Cloud className="size-4" aria-hidden="true" />}</IconTile>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{project.name}</span>
                    <span className="flex items-center gap-1 truncate text-xs text-muted-foreground"><GitBranch className="size-3 shrink-0" aria-hidden="true" /> <span className="truncate">{project.default_branch} · {project.run_config.stack ?? providerName[project.repository.provider]}</span></span>
                  </span>
                  {project.ticket_system
                    ? <Badge variant="outline" className="border-success/20 bg-success-soft text-success">{providerName[project.ticket_system.provider]}</Badge>
                    : <Badge variant="secondary">No tickets</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {user.permissions.manage_team && <WorkspaceReadiness key={`${user.id}:${user.org.id}:${user.session.id}`} />}
    </Page>
  );
}
