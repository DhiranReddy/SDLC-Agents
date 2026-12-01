"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTheme } from "next-themes";
import {
  ArrowUpRight,
  Cable,
  ChartColumn,
  ChevronsUpDown,
  CircleHelp,
  FolderKanban,
  FolderPlus,
  LayoutDashboard,
  LogOut,
  MessageSquareText,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Users,
  Workflow,
} from "lucide-react";
import { api, type CurrentUser, type Project, type Run } from "@/lib/api";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CommandPalette } from "./command-palette";
import { isActiveRun, Logo, LogoMark } from "./ui";

interface WorkspaceData {
  user: CurrentUser;
  projects: Project[];
  runs: Run[];
  workspaceReady: boolean;
  refresh: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceData | null>(null);

export function useWorkspace(): WorkspaceData {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace must be used inside WorkspaceShell");
  return value;
}

const navigation = [
  { href: "/chat", label: "Agent chat", icon: MessageSquareText },
  { href: "/workspace", label: "Overview", icon: LayoutDashboard },
  { href: "/projects", label: "Projects", icon: FolderKanban },
  { href: "/runs", label: "Fix runs", icon: Workflow },
  { href: "/integrations", label: "Integrations", icon: Cable },
];

const organisation = [
  { href: "/team", label: "Team", icon: Users },
  { href: "/usage", label: "Usage", icon: ChartColumn },
];

export function initialsOf(user: Pick<CurrentUser, "name" | "email">): string {
  return (user.name ?? user.email).split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("");
}

export function UserAvatar({ user, className }: { user: Pick<CurrentUser, "name" | "email" | "picture_url">; className?: string }) {
  return (
    <Avatar className={className}>
      {user.picture_url && <AvatarImage src={user.picture_url} alt="" referrerPolicy="no-referrer" />}
      <AvatarFallback className="bg-secondary text-xs font-semibold text-foreground">{initialsOf(user)}</AvatarFallback>
    </Avatar>
  );
}

export function WorkspaceShell({ children, defaultOpen = true }: { children: ReactNode; defaultOpen?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const refresh = useCallback(async () => {
    const [projectResult, runResult] = await Promise.all([api.projects(), api.runs()]);
    setProjects(projectResult.items);
    setRuns(runResult.items);
    setWorkspaceReady(true);
  }, []);

  useEffect(() => {
    let active = true;
    api.me()
      .then(async (current) => {
        if (!active) return;
        setUser(current);
        await refresh().catch(() => undefined);
      })
      .catch(() => {
        if (active) router.replace(`/login?redirect_to=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
      });
    return () => {
      active = false;
    };
  }, [refresh, router]);

  // Keep run statuses fresh while anything is in flight.
  useEffect(() => {
    if (!user || !runs.some((run) => isActiveRun(run.status))) return;
    const timer = window.setInterval(() => void refresh().catch(() => undefined), 10_000);
    return () => window.clearInterval(timer);
  }, [user, runs, refresh]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const signOut = useCallback(async () => {
    await api.logout();
    router.replace("/login");
  }, [router]);

  const context = useMemo(() => (user ? { user, projects, runs, workspaceReady, refresh } : null), [user, projects, runs, workspaceReady, refresh]);

  if (!context || !user) {
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-4 text-sm text-muted-foreground" role="status">
        <LogoMark size={40} className="animate-pulse" />
        Opening your workspace…
      </div>
    );
  }

  const activeCount = runs.filter((run) => isActiveRun(run.status)).length;
  const isDark = resolvedTheme === "dark";
  const currentLabel = pathname.startsWith("/settings")
    ? "Settings"
    : [...navigation, ...organisation].find((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))?.label ?? "Overview";
  const onRunDetail = /^\/runs\/[^/]+$/.test(pathname);

  return (
    <WorkspaceContext.Provider value={context}>
      <SidebarProvider defaultOpen={defaultOpen}>
        <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-md focus:ring-3 focus:ring-ring/50 focus:outline-none">Skip to content</a>
        <Sidebar collapsible="icon">
          <SidebarHeader className="gap-3 pt-4">
            <div className="flex h-8 items-center px-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
              <Logo href="/chat" className="group-data-[collapsible=icon]:[&>span:last-child]:hidden" />
            </div>
            <SidebarMenu>
              <SidebarMenuItem>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <SidebarMenuButton size="lg" className="border bg-background shadow-xs data-[state=open]:bg-sidebar-accent group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:shadow-none" tooltip={user.org.name}>
                      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-secondary text-sm font-bold text-foreground">{(user.org.name[0] ?? "W").toUpperCase()}</span>
                      <span className="grid flex-1 text-left leading-tight">
                        <span className="truncate text-sm font-semibold text-foreground">{user.org.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{user.org.domain ?? "Workspace"}</span>
                      </span>
                      <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" />
                    </SidebarMenuButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-60" align="start" sideOffset={6}>
                    <DropdownMenuLabel className="text-xs text-muted-foreground">Workspace</DropdownMenuLabel>
                    <DropdownMenuItem asChild><Link href="/projects"><FolderKanban /> Projects<DropdownMenuShortcut>{projects.length}</DropdownMenuShortcut></Link></DropdownMenuItem>
                    <DropdownMenuItem asChild><Link href="/integrations"><Cable /> Integrations</Link></DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild><Link href="/onboarding"><FolderPlus /> Connect a repository</Link></DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton onClick={() => setPaletteOpen(true)} tooltip="Search (Ctrl K)" className="text-muted-foreground">
                  <Search />
                  <span>Search</span>
                  <Kbd className="ml-auto">Ctrl K</Kbd>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarHeader>

          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel className="text-sidebar-foreground tracking-[0.12em] uppercase">Workspace</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {navigation.map((item) => {
                    const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                    return (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                          <Link href={item.href}><item.icon /><span>{item.label}</span></Link>
                        </SidebarMenuButton>
                        {item.href === "/runs" && activeCount > 0 && <SidebarMenuBadge className="rounded-full bg-primary text-primary-foreground peer-data-[active=true]/menu-button:text-primary-foreground">{activeCount}</SidebarMenuBadge>}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            <SidebarGroup>
              <SidebarGroupLabel className="text-sidebar-foreground tracking-[0.12em] uppercase">Organisation</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {organisation.map((item) => (
                    <SidebarMenuItem key={item.href}>
                      <SidebarMenuButton asChild isActive={pathname.startsWith(item.href)} tooltip={item.label}>
                        <Link href={item.href}><item.icon /><span>{item.label}</span></Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>

          <SidebarFooter>
            <Link href="/#workflow" className="flex items-center gap-3 rounded-lg bg-sidebar-accent/70 p-3 transition-colors hover:bg-sidebar-accent group-data-[collapsible=icon]:hidden">
              <span className="grid size-8 place-items-center rounded-md bg-background text-muted-foreground shadow-xs"><CircleHelp className="size-4" /></span>
              <span className="grid flex-1 leading-tight">
                <span className="text-sm font-medium text-foreground">Need a hand?</span>
                <span className="text-xs text-muted-foreground">See how the agent works</span>
              </span>
              <ArrowUpRight className="size-4 text-muted-foreground" />
            </Link>
            <SidebarMenu>
              <SidebarMenuItem>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent" tooltip={user.name ?? user.email}>
                      <UserAvatar user={user} className="size-8" />
                      <span className="grid flex-1 text-left leading-tight">
                        <span className="truncate text-sm font-medium text-foreground">{user.name ?? user.email}</span>
                        <span className="truncate text-xs text-muted-foreground capitalize">{user.role.replaceAll("_", " ")}</span>
                      </span>
                      <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" />
                    </SidebarMenuButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-60" side="top" align="start" sideOffset={6}>
                    <DropdownMenuLabel className="flex items-center gap-3 font-normal">
                      <UserAvatar user={user} className="size-9" />
                      <span className="grid min-w-0 leading-tight">
                        <span className="truncate font-medium">{user.name ?? user.email}</span>
                        <span className="truncate text-xs text-muted-foreground">{user.email}</span>
                      </span>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuItem asChild><Link href="/settings"><Settings /> Account settings</Link></DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setTheme(isDark ? "light" : "dark")}>{isDark ? <Sun /> : <Moon />} {isDark ? "Light theme" : "Dark theme"}</DropdownMenuItem>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void signOut()}><LogOut /> Sign out</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
          <SidebarRail />
        </Sidebar>

        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/85 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/70 md:px-6">
            <Tooltip>
              <TooltipTrigger asChild><SidebarTrigger className="-ml-1" /></TooltipTrigger>
              <TooltipContent>Toggle sidebar <Kbd className="ml-1">Ctrl B</Kbd></TooltipContent>
            </Tooltip>
            <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
            <Breadcrumb className="min-w-0">
              <BreadcrumbList>
                <BreadcrumbItem className="hidden truncate md:block">{user.org.name}</BreadcrumbItem>
                <BreadcrumbSeparator className="hidden md:block" />
                {onRunDetail ? (
                  <>
                    <BreadcrumbItem><Link href="/runs" className="transition-colors hover:text-foreground">Fix runs</Link></BreadcrumbItem>
                    <BreadcrumbSeparator />
                    <BreadcrumbItem><BreadcrumbPage>Run details</BreadcrumbPage></BreadcrumbItem>
                  </>
                ) : (
                  <BreadcrumbItem><BreadcrumbPage>{currentLabel}</BreadcrumbPage></BreadcrumbItem>
                )}
              </BreadcrumbList>
            </Breadcrumb>
            <div className="ml-auto flex items-center gap-1.5">
              <span className="mr-2 hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex"><ShieldCheck className="size-3.5" /> Secure workspace</span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-8" onClick={() => setTheme(isDark ? "light" : "dark")} aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}>
                    {isDark ? <Sun /> : <Moon />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{isDark ? "Light theme" : "Dark theme"}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link href="/settings" className="rounded-full ring-offset-background transition hover:ring-2 hover:ring-ring/40"><span className="sr-only">Account settings</span><span aria-hidden="true"><UserAvatar user={user} className="size-8" /></span></Link>
                </TooltipTrigger>
                <TooltipContent>Account settings</TooltipContent>
              </Tooltip>
            </div>
          </header>
          <main id="main-content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">{children}</main>
        </SidebarInset>
        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} projects={projects} runs={runs} onSignOut={signOut} />
      </SidebarProvider>
    </WorkspaceContext.Provider>
  );
}
