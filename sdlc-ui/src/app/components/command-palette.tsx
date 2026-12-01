"use client";

import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef } from "react";
import { useTheme } from "next-themes";
import { Activity, Cable, FolderGit2, FolderKanban, FolderPlus, LayoutDashboard, LogOut, MessageSquareText, Moon, Settings, Sun, Workflow } from "lucide-react";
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
  { label: "Activity", icon: Activity, href: "/activity" },
  { label: "Settings", icon: Settings, href: "/settings" },
];

export function CommandPalette({ open, onOpenChange, projects, runs, onSignOut, canOnboard = false, canViewActivity = false }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Project[];
  runs: Run[];
  onSignOut: () => void;
  canOnboard?: boolean;
  canViewActivity?: boolean;
}) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  // The palette opens from a shortcut, not a trigger button, so remember where focus was to return it on close.
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);

  function restoreFocus(event: Event) {
    const target = returnFocus.current;
    if (target && target.isConnected && target !== document.body) {
      event.preventDefault();
      target.focus();
    }
  }

  function run(action: () => void) {
    onOpenChange(false);
    action();
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} onCloseAutoFocus={restoreFocus} title="Search" description="Jump to a page, project or fix run">
      <Command label="Search pages, projects and fix runs">
      <CommandInput placeholder="Search pages, projects and fix runs…" />
      <CommandList className="max-h-[420px]">
        <CommandEmpty>No results found.</CommandEmpty>
        <CommandGroup heading="Go to">
          {pages.filter((page) => canViewActivity || page.href !== "/activity").map((page) => (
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
          {canOnboard && <CommandItem value="action onboard projects connect repository" onSelect={() => run(() => router.push("/onboarding?step=1"))}><FolderPlus /> Onboard projects</CommandItem>}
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
