"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowUpRight, Cloud, FolderPlus, GitBranch, HeartPulse, Search, SearchX, Settings2, ShieldCheck, Terminal, Ticket } from "lucide-react";
import { providerName } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { GitHubMark } from "../../components/brand-marks";
import { EmptyBlock, IconTile, Page, PageHeader } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";

export default function ProjectsPage() {
  const { user, projects, runs } = useWorkspace();
  const canOnboard = user.permissions.onboard_projects;
  const [query, setQuery] = useState("");
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return projects.filter((project) => !needle || `${project.name} ${project.repository.owner}/${project.repository.name}`.toLowerCase().includes(needle));
  }, [projects, query]);

  return (
    <Page>
      <PageHeader
        eyebrow="Your codebases"
        title="Projects"
        description="Each project has its own base branch, detected toolchain and change limits. The agent works on a dedicated branch and never merges."
        actions={
          canOnboard && (
            <Button asChild>
              <Link href="/onboarding?step=1">
                <FolderPlus data-icon="inline-start" /> Onboard projects
              </Link>
            </Button>
          )
        }
      />

      {projects.length > 3 && (
        <InputGroup className="h-9 max-w-sm bg-card">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Search ${projects.length} projects`}
            aria-label="Search projects"
          />
        </InputGroup>
      )}

      {projects.length === 0 ? (
        canOnboard ? (
          <EmptyBlock
            icon={FolderPlus}
            title="Your first project is one step away"
            className="py-16"
            action={
              <Button asChild>
                <Link href="/onboarding?step=1">
                  Onboard projects <ArrowUpRight data-icon="inline-end" />
                </Link>
              </Button>
            }
          >
            Pick any GitHub or Azure DevOps repositories you can access — public or private.
          </EmptyBlock>
        ) : (
          <EmptyBlock icon={FolderPlus} title="No projects yet" className="py-16">
            Ask a Super admin to onboard projects for this team.
          </EmptyBlock>
        )
      ) : visible.length === 0 ? (
        <EmptyBlock icon={SearchX} title="No matching projects">
          No projects match “{query}”.
        </EmptyBlock>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {visible.map((project) => {
            const projectRuns = runs.filter((run) => run.project_id === project.id);
            const commands = [project.run_config.build && "build", project.run_config.lint && "lint", project.run_config.test && "test"].filter(Boolean);
            return (
              <Card key={project.id} className="transition-shadow hover:shadow-md">
                <CardHeader className="flex items-start gap-3">
                  <IconTile tone="brand" className="size-10">
                    {project.repository.provider === "github" ? <GitHubMark width={18} height={18} /> : <Cloud className="size-[18px]" aria-hidden="true" />}
                  </IconTile>
                  <div className="min-w-0 flex-1">
                    <h2 className="break-words text-base font-semibold tracking-tight">{project.name}</h2>
                    <a
                      href={project.repository.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex max-w-full items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <span className="truncate font-mono">
                        {project.repository.owner}/{project.repository.name}
                      </span>
                      <ArrowUpRight className="size-3 shrink-0" aria-hidden="true" />
                    </a>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col gap-3">
                  {project.description && <p className="line-clamp-3 text-sm text-pretty text-muted-foreground">{project.description}</p>}
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant="secondary" className="max-w-full">
                      <GitBranch className="shrink-0" /> <span className="truncate font-mono">{project.default_branch}</span>
                    </Badge>
                    {project.run_config.stack && (
                      <Badge variant="outline" className="max-w-full">
                        <Terminal className="shrink-0" /> <span className="truncate">{project.run_config.stack}</span>
                      </Badge>
                    )}
                    {project.ticket_system ? (
                      <Badge variant="outline" className="max-w-full border-success/20 bg-success-soft text-success">
                        <Ticket className="shrink-0" /> <span className="truncate">{providerName[project.ticket_system.provider]} · {project.ticket_system.project_key}</span>
                      </Badge>
                    ) : (
                      <Badge variant="outline">
                        <Ticket /> Tickets optional
                      </Badge>
                    )}
                  </div>
                  {!project.ticket_system && canOnboard && (
                    <Link
                      href={`/onboarding?step=2&project_id=${project.id}`}
                      className="mt-auto inline-flex w-fit items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
                    >
                      Link Jira or Azure Boards <ArrowUpRight className="size-3.5" aria-hidden="true" />
                    </Link>
                  )}
                </CardContent>
                <CardFooter className="flex-col items-stretch gap-3 text-xs text-muted-foreground">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />{" "}
                      <span className="truncate">{commands.length ? `Checks: ${commands.join(", ")}` : "No checks detected"}</span>
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {projectRuns.length} {projectRuns.length === 1 ? "run" : "runs"}
                    </span>
                  </div>
                  <nav aria-label={`${project.name} pages`} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-3">
                    <Link href={`/projects/${project.id}/lifecycle`} className="inline-flex items-center gap-1 py-1 font-medium text-foreground hover:underline">
                      <HeartPulse className="size-3.5" aria-hidden="true" /> Lifecycle
                    </Link>
                    <Link href={`/projects/${project.id}/insights`} className="py-1 font-medium text-foreground hover:underline">Insights</Link>
                    <Link href={`/projects/${project.id}/quality`} className="py-1 font-medium text-foreground hover:underline">Quality</Link>
                    <Link href={`/projects/${project.id}/monitoring`} className="py-1 font-medium text-foreground hover:underline">Monitoring</Link>
                    {user.permissions.manage_team && (
                      <Link href={`/projects/${project.id}`} className="inline-flex items-center gap-1 py-1 font-medium text-foreground hover:underline">
                        <Settings2 className="size-3.5" aria-hidden="true" /> Settings
                      </Link>
                    )}
                  </nav>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
    </Page>
  );
}
