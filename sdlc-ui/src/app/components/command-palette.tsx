"use client";

import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Cable, FolderGit2, FolderKanban, FolderPlus, LayoutDashboard, LogOut, MessageSquareText, Moon, Settings, Sun, Workflow } from "lucide-react";
import type { Project, Run } from "@/lib/api";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { RunBadge } from "./ui";

const pages = [
  { label: "Overview", icon: LayoutDashboard, href: "/workspace" },
  { label: "Agent chat", icon: MessageSquareText, href: "/chat" },
  { label: "Projects", icon: FolderKanban, href: "/projects" },
  { label: "Integrations", icon: Cable, href: "/integrations" },
  { label: "Fix runs", icon: Workflow, href: "/runs" },
  { label: "Settings", icon: Settings, href: "/settings" },
];

export function CommandPalette({ open, onOpenChange, projects, runs, onSignOut }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Project[];
  runs: Run[];
  onSignOut: () => void;
}) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();

  function run(action: () => void) {
    onOpenChange(false);
    action();
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Jump to a page, project or fix run">
      <Command>
      <CommandInput placeholder="Search pages, projects and fix runs…" />
      <CommandList className="max-h-[420px]">
        <CommandEmpty>No results found.</CommandEmpty>
        <CommandGroup heading="Go to">
          {pages.map((page) => (
            <CommandItem key={page.href} value={`page ${page.label}`} onSelect={() => run(() => router.push(page.href))}>
              <page.icon /> {page.label}
            </CommandItem>
          ))}
        </CommandGroup>
        {runs.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Fix runs">
              {runs.slice(0, 25).map((item) => (
                <CommandItem key={item.id} value={`run ${item.ticket.id} ${item.ticket.title} ${item.project_name}`} onSelect={() => run(() => router.push(`/runs/${item.id}`))}>
                  <Workflow />
                  <span className="min-w-0 flex-1 truncate"><span className="font-medium">{item.ticket.id}</span> · {item.ticket.title}</span>
                  <RunBadge status={item.status} className="h-5 text-[11px]" />
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {projects.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Projects">
              {projects.map((project) => (
                <CommandItem key={project.id} value={`project ${project.name} ${project.repository.owner}/${project.repository.name}`} onSelect={() => run(() => router.push("/projects"))}>
                  <FolderGit2 />
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  <CommandShortcut className="tracking-normal">{project.repository.owner}/{project.repository.name}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        <CommandSeparator />
        <CommandGroup heading="Actions">
          <CommandItem value="action connect repository" onSelect={() => run(() => router.push("/onboarding"))}><FolderPlus /> Connect a repository</CommandItem>
          <CommandItem value="action toggle theme dark light" onSelect={() => run(() => setTheme(resolvedTheme === "dark" ? "light" : "dark"))}>
            {resolvedTheme === "dark" ? <Sun /> : <Moon />} Switch to {resolvedTheme === "dark" ? "light" : "dark"} theme
          </CommandItem>
          <CommandItem value="action sign out" onSelect={() => run(onSignOut)}><LogOut /> Sign out</CommandItem>
        </CommandGroup>
      </CommandList>
      </Command>
    </CommandDialog>
  );
}
