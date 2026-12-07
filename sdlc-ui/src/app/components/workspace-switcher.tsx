"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronsUpDown, Mail, Plus, UserRound, Users } from "lucide-react";
import type { CurrentUser } from "@/lib/api";
import { roleLabel } from "@/lib/team-api";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "./ui";

export function WorkspaceSwitcher({ user, switching, onSwitch, onCreate }: {
  user: CurrentUser; switching: string; onSwitch: (id: string, name: string) => Promise<void>; onCreate: () => void;
}) {
  const [open, setOpen] = useState(false);
  const teams = user.teams.length ? user.teams : [{
    ...user.org, role: user.role, is_current: true, member_count: 0, project_count: 0, created_at: "",
  }];
  const sorted = [...teams].sort((a, b) => Number(b.id === user.org.id) - Number(a.id === user.org.id) || a.name.localeCompare(b.name));
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <SidebarMenuButton size="lg" tooltip={`${user.org.name} · ${user.role_label}`}
        className="border bg-background shadow-xs data-[state=open]:bg-sidebar-accent group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:shadow-none">
        <span className="sr-only">Switch workspace:</span>{" "}
        <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-lg border bg-secondary text-foreground">{user.org.is_personal ? <UserRound className="size-4" /> : <Users className="size-4" />}</span>
        <span className="grid min-w-0 flex-1 text-left leading-tight"><span className="truncate text-sm font-semibold text-foreground">{user.org.name}</span><span className="truncate text-xs text-muted-foreground">{user.org.is_personal ? "Personal workspace" : user.role_label}</span></span>
        <ChevronsUpDown className="ml-auto size-4 shrink-0 text-muted-foreground" />
      </SidebarMenuButton>
    </PopoverTrigger>
    <PopoverContent align="start" sideOffset={6} className="w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0" aria-label="Workspace switcher">
      <div className="border-b px-3 py-3"><p className="font-semibold">Switch workspace</p><p className="mt-1 text-xs text-muted-foreground">Projects, runs and permissions follow the workspace you select.</p></div>
      <Command label="Find a workspace">
        <CommandInput placeholder="Find a workspace..." aria-label="Find a workspace" disabled={Boolean(switching)} />
        <CommandList aria-label="Your workspaces" className="max-h-[min(18rem,45dvh)]">
          <CommandEmpty>No workspaces match your search.</CommandEmpty>
          <CommandGroup heading="Your workspaces">
            {sorted.map((team) => <CommandItem key={team.id} value={team.id} keywords={[team.name, team.is_personal ? "personal" : "team"]}
              disabled={Boolean(switching) || team.id === user.org.id} className={`items-start gap-2.5 py-3 [&>svg:last-child]:hidden ${team.id === user.org.id ? "data-[disabled=true]:opacity-100" : ""}`}
              onSelect={() => { void onSwitch(team.id, team.name); }}>
              <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background">{team.is_personal ? <UserRound /> : <Users />}</span>
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="break-words font-medium">{team.name}</span>
                <span className="text-xs text-muted-foreground">{team.is_personal ? "Personal workspace" : roleLabel(team.role)} · {team.project_count} project{team.project_count === 1 ? "" : "s"}</span>
                {team.id === user.org.id && <StatusBadge className="w-fit">Current workspace</StatusBadge>}
              </span>
              {switching === team.id && <Spinner aria-label="Switching workspace" />}
            </CommandItem>)}
          </CommandGroup>
        </CommandList>
      </Command>
      <div className="grid gap-1 border-t bg-muted/30 p-2">
        <Button asChild size="sm" variant="ghost" className="justify-start"><Link href="/team#your-teams" onClick={() => setOpen(false)}><Mail /> Workspaces &amp; invitations</Link></Button>
        {user.permissions.create_team && <Button size="sm" variant="outline" className="justify-start" onClick={() => { setOpen(false); onCreate(); }}><Plus /> New workspace</Button>}
      </div>
    </PopoverContent>
  </Popover>;
}
