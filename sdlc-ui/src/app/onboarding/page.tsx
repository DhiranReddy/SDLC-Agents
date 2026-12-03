"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CircleCheck,
  CircleX,
  Cloud,
  FolderGit2,
  GitBranch,
  Info,
  Link2,
  Lock,
  MessageSquareText,
  PanelsTopLeft,
  Plus,
  ShieldCheck,
  Ticket,
  TriangleAlert,
  UserPlus,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  ApiError,
  publishTeamChange,
  type AccessibleRepository,
  type Connection,
  type ConnectionProvider,
  type CurrentUser,
  type JiraProjectOption,
  type Project,
  type RepositoryProvider,
  type TicketProvider,
  type OnboardingStep,
} from "@/lib/api";
import { providerName } from "@/lib/format";
import { teamApi } from "@/lib/team-api";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GitHubMark } from "../components/brand-marks";
import { TeamSetupForm } from "../components/team-setup-form";
import { RepositoryPicker } from "../components/repository-picker";
import { Logo, LogoMark } from "../components/ui";

const repoProviders: Array<{ id: RepositoryProvider; label: string }> = [
  { id: "github", label: "GitHub" },
  { id: "azure_devops", label: "Azure DevOps" },
];

/** "Sign in" is always done by the time this page loads; steps 1–3 follow it. */
const steps = ["Sign in", "Repositories", "Tickets", "Team"] as const;
const LAST_STEP = 3;

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** Comparable form of a repository URL (case, trailing slash and ".git" ignored). */
const normalizeUrl = (url: string) => url.trim().toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "");

type OnboardStatus = "idle" | "onboarding" | "done" | "error";

interface Selection {
  provider: RepositoryProvider;
  repo: AccessibleRepository;
  projectName: string;
  baseBranch: string;
  /** null while loading; empty when the branches couldn't be listed (the base branch is typed instead). */
  branches: string[] | null;
  status: OnboardStatus;
  error?: string;
  project?: Project;
}

function manualRepository(url: string): AccessibleRepository {
  const clean = url.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  const name = parts.at(-1) ?? clean;
  return {
    full_name: parts.length >= 2 ? `${parts.at(-2)}/${name}` : name,
    url: url.trim(),
    default_branch: null,
    private: false,
    organization: null,
    description: null,
    language: null,
    updated_at: null,
    can_push: null,
    archived: false,
  };
}

export default function OnboardingPage() {
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [step, setStep] = useState(1);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [githubAppAccount, setGithubAppAccount] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [provider, setProvider] = useState<RepositoryProvider>("github");
  const [repositories, setRepositories] = useState<AccessibleRepository[]>([]);
  const [repoMeta, setRepoMeta] = useState<{ truncated: boolean; manage_access_url: string | null }>({ truncated: false, manage_access_url: null });
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [selection, setSelection] = useState<Selection[]>([]);
  const [useManualUrl, setUseManualUrl] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  const [ticketProjectId, setTicketProjectId] = useState("");
  const [ticketProvider, setTicketProvider] = useState<TicketProvider>("jira");
  const [ticketKey, setTicketKey] = useState("");
  const [jiraProjects, setJiraProjects] = useState<JiraProjectOption[]>([]);
  const [jiraProjectId, setJiraProjectId] = useState("");
  const [jiraProjectsLoading, setJiraProjectsLoading] = useState(false);
  const [jiraProjectsError, setJiraProjectsError] = useState("");
  const [jiraReloadKey, setJiraReloadKey] = useState(0);
  const [wizard, setWizard] = useState(false);
  const [teamProjects, setTeamProjects] = useState(false);
  const [teamStarted, setTeamStarted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const canOnboard = user?.permissions.onboard_projects ?? false;
  const providerConnection = useMemo(
    () => connections.find((connection) => connection.provider === provider),
    [connections, provider],
  );
  const useGithubApp = provider === "github" && githubAppAccount !== null;
  const ticketConnectionProvider: ConnectionProvider = ticketProvider === "jira" ? "atlassian" : "azure_devops";
  const ticketConnected = connections.some((connection) => connection.provider === ticketConnectionProvider);
  const ticketProject = projects.find((item) => item.id === ticketProjectId) ?? null;
  const jiraConnection = connections.find((connection) => connection.provider === "atlassian");
  const jiraProject = jiraProjects.find((item) => `${item.cloud_id}:${item.id}` === jiraProjectId);
  const ticketReady = ticketProvider === "jira"
    ? Boolean(jiraProject) && !jiraProjectsLoading && !jiraProjectsError
    : Boolean(ticketKey.trim());
  const onboardedUrls = useMemo(() => {
    const map: Record<string, string> = {};
    for (const project of projects) map[normalizeUrl(project.repository.url)] = "Already onboarded";
    return map;
  }, [projects]);
  const unavailable = useMemo(() => {
    const map: Record<string, string> = {};
    for (const repo of repositories) {
      const done = selection.find((item) => item.repo.url === repo.url && item.status === "done");
      if (!done && onboardedUrls[normalizeUrl(repo.url)]) map[repo.url] = onboardedUrls[normalizeUrl(repo.url)];
    }
    return map;
  }, [repositories, onboardedUrls, selection]);
  const pending = selection.filter((item) => item.status !== "done");
  const onboarded = selection.filter((item) => item.status === "done");
  const onboarding = selection.some((item) => item.status === "onboarding");
  const missingBranch = pending.some((item) => !item.baseBranch.trim() || item.branches === null);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const requestedStep = Number(params.get("step"));
    const teamProjectMode = params.get("team_projects") === "1";
    setTeamProjects(teamProjectMode);
    const requestedProvider = params.get("provider");
    if (requestedProvider === "github" || requestedProvider === "azure_devops") setProvider(requestedProvider);
    void (async () => {
      try {
        const me = await api.me();
        const [accountResult, projectResult, appResult, progress] = await Promise.all([
          api.connections(), api.projects(), me.permissions.onboard_projects ? api.githubApp() : Promise.resolve(null), api.onboarding(),
        ]);
        if (!active) return;
        const activeWizard = progress.step !== "complete" && !teamProjectMode;
        setWizard(activeWizard);
        const persistedStep = { source: 1, jira: 2, team: 3, complete: 1 }[progress.step];
        setStep(activeWizard ? persistedStep : requestedStep >= 1 && requestedStep <= LAST_STEP ? requestedStep : 1);
        setUser(me);
        setConnections(accountResult.items);
        setGithubAppAccount(appResult?.installation?.account_login ?? null);
        setProjects(projectResult.items);
        const requestedProject = projectResult.items.find((item) => item.id === params.get("project_id"));
        setTicketProjectId(requestedProject?.id ?? projectResult.items.find((item) => !item.ticket_system)?.id ?? projectResult.items[0]?.id ?? "");
        const connected = params.get("connected");
        if (connected) {
          toast.success(`${providerName[connected] ?? connected} connected`, {
            description: connected === "github" || connected === "azure_devops" ? "Pick the repositories to onboard below." : "You can finish linking now.",
          });
          if (connected === "github" || connected === "azure_devops") setProvider(connected);
        }
        if (params.get("connection_error")) setError(params.get("connection_error") ?? "The connection could not be completed.");
        if (connected || params.get("connection_error")) {
          // Keep the step and project, drop the one-time status flags so a refresh doesn't repeat them.
          ["connected", "connection_error", "provider"].forEach((key) => params.delete(key));
          const query = params.toString();
          window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
        }
      } catch (reason) {
        if (active && reason instanceof ApiError && reason.status === 401) router.replace("/login?intent=signup&redirect_to=/onboarding");
        else if (active) setError(message(reason));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    if ((!providerConnection && !useGithubApp) || !canOnboard) {
      setRepositories([]);
      return;
    }
    let active = true;
    setReposLoading(true);
    setReposError("");
    void api.repositories(provider)
      .then((result) => {
        if (!active) return;
        setRepositories(result.items);
        setRepoMeta({ truncated: result.truncated, manage_access_url: result.manage_access_url });
      })
      .catch((reason: unknown) => {
        if (active) setReposError(message(reason));
      })
      .finally(() => {
        if (active) setReposLoading(false);
      });
    return () => {
      active = false;
    };
  }, [provider, providerConnection, useGithubApp, canOnboard, reloadKey]);

  useEffect(() => {
    if (step !== 2 || !jiraConnection || !canOnboard) return;
    let active = true;
    setJiraProjectsLoading(true);
    setJiraProjectsError("");
    setJiraProjects([]);
    void api.jiraProjects()
      .then(({ items }) => {
        if (!active) return;
        setJiraProjects(items);
        setJiraProjectId((current) => items.some((item) => `${item.cloud_id}:${item.id}` === current)
          ? current : items.length === 1 ? `${items[0].cloud_id}:${items[0].id}` : "");
      })
      .catch((reason: unknown) => {
        if (active) setJiraProjectsError(message(reason));
      })
      .finally(() => {
        if (active) setJiraProjectsLoading(false);
      });
    return () => { active = false; };
  }, [step, jiraConnection, canOnboard, jiraReloadKey]);

  const updateSelection = useCallback((url: string, change: Partial<Selection>) => {
    setSelection((list) => list.map((item) => (item.repo.url === url ? { ...item, ...change } : item)));
  }, []);

  const loadBranches = useCallback(async (repoProvider: RepositoryProvider, repo: AccessibleRepository) => {
    try {
      const result = await api.branches(repoProvider, repo.url);
      const preferred = result.default_branch ?? repo.default_branch;
      setSelection((list) => list.map((item) => (item.repo.url === repo.url
        ? { ...item, branches: result.items, baseBranch: item.baseBranch && result.items.includes(item.baseBranch) ? item.baseBranch : preferred && result.items.includes(preferred) ? preferred : result.items[0] ?? preferred ?? "" }
        : item)));
    } catch {
      // Fall back to typing the branch; the server verifies it when the project is saved.
      setSelection((list) => list.map((item) => (item.repo.url === repo.url ? { ...item, branches: [], baseBranch: item.baseBranch || repo.default_branch || "main" } : item)));
    }
  }, []);

  function addRepository(repo: AccessibleRepository, repoProvider = provider) {
    setError("");
    setSelection((list) => [...list, {
      provider: repoProvider,
      repo,
      projectName: repo.full_name.split("/").at(-1) || repo.full_name,
      baseBranch: repo.default_branch ?? "",
      branches: null,
      status: "idle",
    }]);
    void loadBranches(repoProvider, repo);
  }

  function toggleRepository(repo: AccessibleRepository) {
    const existing = selection.find((item) => item.repo.url === repo.url);
    if (existing) {
      if (existing.status === "done" || existing.status === "onboarding") return;
      setSelection((list) => list.filter((item) => item.repo.url !== repo.url));
    } else {
      addRepository(repo);
    }
  }

  function addManualRepository() {
    const url = manualUrl.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setError(`Enter the full repository URL, e.g. ${provider === "github" ? "https://github.com/acme/payments" : "https://dev.azure.com/acme/Payments/_git/api"}.`);
      return;
    }
    if (selection.some((item) => normalizeUrl(item.repo.url) === normalizeUrl(url))) {
      setError("That repository is already selected.");
      return;
    }
    if (onboardedUrls[normalizeUrl(url)]) {
      setError("That repository is already onboarded in this team.");
      return;
    }
    addRepository(manualRepository(url));
    setManualUrl("");
  }

  async function connectAccount(account: ConnectionProvider, returnStep = step) {
    setBusy(true);
    setError("");
    try {
      const returnPath = returnStep === 2 && ticketProjectId
        ? `/onboarding?step=2&project_id=${ticketProjectId}`
        : `/onboarding?step=${returnStep}`;
      const result = await api.authorizeConnection(account, returnPath);
      window.location.assign(result.authorize_url);
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }

  async function onboardSelected(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending.length) {
      if (onboarded.length) goToStep(2);
      else setError("Choose at least one repository.");
      return;
    }
    if (missingBranch) {
      setError("Choose the base branch for every selected repository.");
      return;
    }
    setBusy(true);
    setError("");
    const created: Project[] = [];
    let failed = 0;
    // One request per repository, in order, so each one reports its own result.
    for (const item of pending) {
      updateSelection(item.repo.url, { status: "onboarding", error: undefined });
      const branch = item.baseBranch.trim();
      try {
        const project = await api.onboardProject({
          project_name: item.projectName.trim() || item.repo.full_name.split("/").at(-1) || "My project",
          description: item.repo.description?.trim() || undefined,
          provider: item.provider,
          repository_url: item.repo.url,
          branches: [branch],
          default_branch: branch,
        });
        created.push(project);
        updateSelection(item.repo.url, { status: "done", project });
      } catch (reason) {
        failed += 1;
        updateSelection(item.repo.url, { status: "error", error: message(reason) });
      }
    }
    if (created.length) {
      setProjects((list) => [...list, ...created]);
      setTicketProjectId((current) => (created.some((project) => project.id === current) ? current : created[0].id));
    }
    if (created.length && !failed) toast.success(created.length === 1 ? `${created[0].name} is onboarded.` : `${created.length} projects onboarded.`);
    else if (created.length) toast.warning(`${created.length} onboarded, ${failed} failed. Fix or remove the failed ones and try again.`);
    else toast.error(failed === 1 ? "The repository could not be onboarded." : "None of the repositories could be onboarded.");
    setBusy(false);
  }

  async function connectTickets(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ticketProject) {
      setError("Onboard a repository before linking a ticket system.");
      return;
    }
    if (ticketProvider === "jira" && !jiraProject) {
      setError("Select a Jira project to link.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const linkedSystem = await api.connectTicketSystem({
        project_id: ticketProject.id,
        provider: ticketProvider,
        project_key: ticketProvider === "jira" && jiraProject ? jiraProject.key : ticketKey.trim(),
        ...(ticketProvider === "jira" && jiraProject ? { jira_site: jiraProject.cloud_id } : {}),
      });
      toast.success(`${providerName[ticketProvider]} is linked to ${ticketProject.name}.`);
      const linked = projects.map((item) => (item.id === ticketProject.id
        ? { ...item, ticket_system: { provider: linkedSystem.provider, site_url: linkedSystem.site_url, project_key: linkedSystem.project_key } }
        : item));
      setProjects(linked);
      setTicketKey("");
      const nextProject = onboarded.map((item) => item.project).find((project) => project && !linked.find((entry) => entry.id === project.id)?.ticket_system);
      if (nextProject) setTicketProjectId(nextProject.id);
      else goToStep(3);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  async function goToStep(next: number) {
    setError("");
    try {
      if (wizard) await api.updateOnboarding((["source", "source", "jira", "team"] as OnboardingStep[])[next]);
    } catch (reason) {
      setError(message(reason));
      return;
    }
    setStep(next);
    const params = new URLSearchParams(window.location.search);
    params.set("step", String(next));
    window.history.replaceState(null, "", `${window.location.pathname}?${params}`);
  }

  async function finish() {
    try {
      if (wizard) await api.updateOnboarding("complete");
      router.push("/chat");
    } catch (reason) { setError(message(reason)); }
  }

  if (!loading && !user) return <main className="p-8" role="alert">{error || "Could not load setup."} <Button onClick={() => window.location.reload()}>Retry</Button></main>;
  if (loading || !user) {
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-4 bg-background text-sm text-muted-foreground" role="status">
        <LogoMark size={40} className="animate-pulse" />
        <span>Preparing your workspace…</span>
      </div>
    );
  }

  const providerLabel = providerName[provider];

  const recoveringTeam = step === 3 && typeof window !== "undefined" && Boolean(sessionStorage.getItem(`team-setup:${user.email.toLowerCase()}`));
  if (wizard && !user.org.is_personal && !recoveringTeam) {
    const personal = user.teams.find((team) => team.is_personal);
    return <main className="p-8 space-y-4"><h1>Continue personal setup</h1><p>Setup creates personal projects in your private workspace. Switch there to continue.</p>
      {error && <p role="alert">{error}</p>}
      <Button disabled={!personal || busy} onClick={() => { if (!personal) return; setBusy(true); void teamApi.switchTeam(personal.id).then(() => window.location.reload()).catch((reason) => { setError(message(reason)); setBusy(false); }); }}>Switch to personal workspace</Button>
      <Button variant="ghost" onClick={() => router.push("/chat")}>Finish later</Button>
    </main>;
  }

  return (
    <main className="min-h-svh bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-5 sm:px-8">
          <Logo />
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => router.push("/chat")}>
            {onboarded.length ? "Finish later" : "Skip for now"} <ArrowRight data-icon="inline-end" />
          </Button>
        </div>
      </header>

      <div className="mx-auto w-full max-w-2xl px-5 pt-10 pb-16 sm:px-8 sm:pt-14">
        <div className="animate-fade-up">
          <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            <span className="size-1.5 rounded-full bg-brand-accent" /> Set up {user.org.name}
          </p>
          <h1 className="mt-4 text-3xl leading-[1.1] font-semibold tracking-[-0.035em] text-foreground sm:text-4xl">
            {canOnboard ? <>Let&apos;s connect<br /><span className="text-brand-accent">your projects.</span></> : <>Welcome to<br /><span className="text-brand-accent">{user.org.name}.</span></>}
          </h1>
          <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-muted-foreground">
            {canOnboard
              ? "Pick the repositories the agent should work on. Ticket tracking and inviting your team are optional — you can do them now or later."
              : `You're signed in as a ${user.role_label}. Projects for this team are onboarded by its Super admins.`}
          </p>
        </div>

        {!canOnboard ? (
          <Card className="mt-10 gap-0 py-0 shadow-sm">
            <StepHeading icon={FolderGit2} title="Ask a Super admin to onboard projects" description="Only Super admins can connect repositories and ticket systems to a team." />
            <CardContent className="flex flex-col gap-4 px-5 pb-6 sm:px-6">
              <Note icon={Info}>
                {user.permissions.push_branch
                  ? "As a Solution developer you can start fixes and push feature branches — including fixes a Contributor prepared — once projects are onboarded."
                  : "As a Contributor you can read tickets, chat with the agent and start fixes. Your fixes are saved as prepared; share the run ID with a Solution developer or Super admin to push them."}
              </Note>
              {projects.length > 0 && (
                <p className="text-sm text-muted-foreground">This team already has {projects.length} {projects.length === 1 ? "project" : "projects"} you can work on.</p>
              )}
            </CardContent>
            <CardFooter className="justify-end gap-2 px-5 py-4 sm:px-6">
              <Button asChild variant="outline"><Link href="/team">See your team</Link></Button>
              <Button onClick={() => router.push("/chat")}><MessageSquareText data-icon="inline-start" /> Open chat</Button>
            </CardFooter>
          </Card>
        ) : (
          <>
            <ol className="mt-10 flex items-center" aria-label={`Setup step ${step + 1} of ${steps.length}`}>
              {steps.map((label, index) => {
                const done = step > index;
                const current = step === index;
                return (
                  <li className={cn("flex items-center", index < steps.length - 1 && "flex-1")} key={label} aria-current={current ? "step" : undefined}>
                    <span className="flex items-center gap-2.5">
                      <span
                        className={cn(
                          "grid size-7 shrink-0 place-items-center rounded-full border text-xs font-semibold tabular-nums transition-all duration-300",
                          done && "border-primary bg-primary text-primary-foreground",
                          current && "border-primary bg-card text-foreground ring-4 ring-primary/10",
                          !done && !current && "bg-card text-muted-foreground",
                        )}
                      >
                        {done ? <Check className="size-3.5" aria-hidden="true" /> : index + 1}
                      </span>
                      <span className={cn("text-sm font-medium", current || done ? "text-foreground" : "text-muted-foreground", !current && "hidden sm:inline")}>{label}</span>
                    </span>
                    {index < steps.length - 1 && (
                      <span className="mx-3 h-px flex-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
                        <span className={cn("block h-full bg-primary transition-all duration-500", done ? "w-full" : "w-0")} />
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>

            <Card className="mt-6 gap-0 py-0 shadow-sm">
              {step === 1 && (
                <form onSubmit={(event) => void onboardSelected(event)}>
                  <StepHeading icon={FolderGit2} title="Choose repositories" description="Connect GitHub or Azure DevOps, then select every repository this team should work on." />
                  <CardContent className="flex flex-col gap-5 px-5 pb-6 sm:px-6">
                    <ErrorAlert error={error} />
                    <Tabs value={provider} onValueChange={(value) => { setProvider(value as RepositoryProvider); setUseManualUrl(false); setError(""); }}>
                      <TabsList className="grid h-9! w-full grid-cols-2" aria-label="Repository host">
                        {repoProviders.map((item) => (
                          <TabsTrigger value={item.id} key={item.id}>
                            {item.id === "github" ? <GitHubMark width={13} height={13} /> : <Cloud className="size-3.5" aria-hidden="true" />}
                            {item.label}
                            {connections.some((connection) => connection.provider === item.id) && (
                              <span className="size-1.5 rounded-full bg-success" title="Connected" aria-label="Connected" />
                            )}
                          </TabsTrigger>
                        ))}
                      </TabsList>
                    </Tabs>

                    {providerConnection || useGithubApp ? (
                      <>
                        <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3.5 py-2.5">
                          <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-foreground">{useGithubApp ? `GitHub App: ${githubAppAccount}` : `Connected as ${providerConnection?.account_name ?? "your account"}`}</span>
                            <span className="block text-xs text-muted-foreground">{provider === "github" ? "Public and private repositories are shown where access is granted." : "Repositories from accessible organizations."}</span>
                          </span>
                          {!useGithubApp && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void connectAccount(provider)}>Switch account</Button>}
                        </div>

                        {useManualUrl ? (
                          <Field>
                            <FieldLabel htmlFor="repository-url">Repository URL</FieldLabel>
                            <div className="flex gap-2">
                              <Input
                                id="repository-url"
                                className="h-9"
                                placeholder={provider === "github" ? "https://github.com/acme/payments" : "https://dev.azure.com/acme/Payments/_git/api"}
                                value={manualUrl}
                                onChange={(event) => setManualUrl(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    addManualRepository();
                                  }
                                }}
                                autoFocus
                              />
                              <Button type="button" variant="outline" className="h-9" disabled={!manualUrl.trim()} onClick={addManualRepository}><Plus data-icon="inline-start" /> Add</Button>
                            </div>
                            <FieldDescription>Use this for a repository that isn&apos;t in your list but your {providerLabel} account can access.</FieldDescription>
                            <Button type="button" variant="link" size="sm" className="h-auto w-fit! px-0 text-muted-foreground" onClick={() => { setUseManualUrl(false); setManualUrl(""); }}>
                              <ArrowLeft /> Back to my repositories
                            </Button>
                          </Field>
                        ) : (
                          <div className="flex flex-col gap-2">
                            <RepositoryPicker
                              repositories={repositories}
                              loading={reposLoading}
                              error={reposError}
                              selectedUrls={selection.map((item) => item.repo.url)}
                              unavailable={unavailable}
                              manageAccessUrl={repoMeta.manage_access_url}
                              truncated={repoMeta.truncated}
                              onToggle={toggleRepository}
                              onRefresh={() => setReloadKey((value) => value + 1)}
                              onReconnect={() => void connectAccount(provider)}
                            />
                            <Button type="button" variant="link" size="sm" className="h-auto w-fit px-0 text-muted-foreground" onClick={() => setUseManualUrl(true)}>
                              <Link2 /> Add a repository by URL
                            </Button>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="flex flex-col items-center rounded-xl border border-dashed bg-muted/30 px-6 py-10 text-center">
                        <span className={cn("grid size-12 place-items-center rounded-xl shadow-sm", provider === "github" ? "bg-primary text-primary-foreground" : "bg-info-soft text-info")}>
                          {provider === "github" ? <GitHubMark width={22} height={22} /> : <Cloud className="size-5.5" aria-hidden="true" />}
                        </span>
                        <h3 className="mt-4 text-base font-semibold tracking-[-0.01em] text-foreground">Connect {providerLabel} to see your repositories</h3>
                        <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
                          {provider === "github"
                            ? "We'll list every repository you can access — public and private, personal and organization — so you can pick the ones to onboard. Access is used to read code and push fix branches; the agent never merges."
                            : "We'll list repositories across your Azure DevOps organizations. Access is used to read code and push fix branches; the agent never merges."}
                        </p>
                        <Button type="button" size="lg" className="mt-5" disabled={busy} onClick={() => void connectAccount(provider)}>
                          {busy ? <Spinner /> : provider === "github" ? <GitHubMark width={15} height={15} /> : <Cloud />}
                          Connect {providerLabel} <ArrowUpRight data-icon="inline-end" />
                        </Button>
                        <span className="mt-4 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Lock className="size-3" aria-hidden="true" /> Tokens are encrypted and never shared with the sandbox.
                        </span>
                      </div>
                    )}

                    {selection.length > 0 && (
                      <div className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-4 animate-in fade-in slide-in-from-bottom-1">
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">Selected repositories · {selection.length}</p>
                          {onboarded.length > 0 && <span className="text-xs text-success">{onboarded.length} onboarded</span>}
                        </div>
                        <ul className="flex flex-col gap-2.5">
                          {selection.map((item) => (
                            <SelectedRepository
                              key={item.repo.url}
                              item={item}
                              disabled={busy}
                              onChange={(change) => updateSelection(item.repo.url, change)}
                              onRemove={() => setSelection((list) => list.filter((entry) => entry.repo.url !== item.repo.url))}
                            />
                          ))}
                        </ul>
                        <FieldDescription className="text-xs">Fix branches are created from each project&apos;s base branch, and pull requests target it.</FieldDescription>
                      </div>
                    )}

                    <Note icon={Info}>We&apos;ll detect the language and the install, build, lint and test commands of each repository automatically.</Note>
                  </CardContent>
                  <StepFooter step={1}>
                    <Button type="button" variant="ghost" disabled={busy} onClick={() => { if (teamProjects) router.push("/chat"); else void goToStep(2); }}>{teamProjects ? "Done" : "Skip this step"}</Button>
                    {onboarded.length > 0 && pending.length > 0 && (
                      <Button type="button" variant="ghost" disabled={busy} onClick={() => goToStep(2)}>Continue without the rest</Button>
                    )}
                    {pending.length > 0 || !onboarded.length ? (
                      <Button type="submit" disabled={busy || !pending.length || missingBranch}>
                        {onboarding ? <><Spinner /> Onboarding…</> : <>Onboard {pending.length > 1 ? `${pending.length} repositories` : "repository"} <ArrowRight data-icon="inline-end" /></>}
                      </Button>
                    ) : (
                      <Button type="button" onClick={() => goToStep(2)}>Continue <ArrowRight data-icon="inline-end" /></Button>
                    )}
                  </StepFooter>
                </form>
              )}

              {step === 2 && (
                <form onSubmit={(event) => void connectTickets(event)}>
                  <StepHeading icon={Ticket} title="Link a ticket system" description="Optional. Let the agent read bug reports and acceptance criteria from your tickets." />
                  <CardContent className="flex flex-col gap-5 px-5 pb-6 sm:px-6">
                    <ErrorAlert error={error} />
                    {projects.length === 0 ? (
                      <Note icon={Info}>Onboard a repository first — ticket systems are linked per project.</Note>
                    ) : (
                      <Field>
                        <FieldLabel htmlFor="ticket-project">Project</FieldLabel>
                        <Select value={ticketProjectId} onValueChange={setTicketProjectId}>
                          <SelectTrigger id="ticket-project" className="h-9! w-full"><SelectValue placeholder="Choose a project" /></SelectTrigger>
                          <SelectContent>
                            {projects.map((item) => (
                              <SelectItem key={item.id} value={item.id}>
                                {item.name}
                                {item.ticket_system && <span className="text-xs text-muted-foreground">· {providerName[item.ticket_system.provider]} {item.ticket_system.project_key}</span>}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {ticketProject && (
                          <FieldDescription className="truncate text-xs"><span className="font-mono">{ticketProject.repository.url}</span> · <span className="font-mono">{ticketProject.default_branch}</span></FieldDescription>
                        )}
                      </Field>
                    )}
                    <Tabs value={ticketProvider} onValueChange={(value) => setTicketProvider(value as TicketProvider)}>
                      <TabsList className="grid h-9! w-full grid-cols-2" aria-label="Ticket system">
                        <TabsTrigger value="jira"><Ticket className="size-3.5" aria-hidden="true" />Jira</TabsTrigger>
                        <TabsTrigger value="azure_boards"><PanelsTopLeft className="size-3.5" aria-hidden="true" />Azure Boards</TabsTrigger>
                      </TabsList>
                    </Tabs>
                    {ticketConnected ? (
                      <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3.5 py-2.5">
                        <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium text-foreground">{providerName[ticketConnectionProvider]} connected</span>
                          <span className="block text-xs text-muted-foreground">{ticketProvider === "jira" ? "Select an accessible Jira project below, then link and continue." : "Enter the project to link."}</span>
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-3.5 sm:flex-row sm:items-center">
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-card text-foreground">
                          {ticketProvider === "jira" ? <Ticket className="size-4" aria-hidden="true" /> : <PanelsTopLeft className="size-4" aria-hidden="true" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-foreground">Connect {providerName[ticketConnectionProvider]}</p>
                          <p className="text-xs text-muted-foreground">Authorize access to read tickets and post run updates.</p>
                        </div>
                        <Button type="button" size="sm" disabled={busy} onClick={() => void connectAccount(ticketConnectionProvider, 2)}>
                          {busy && <Spinner />} Connect <ArrowUpRight data-icon="inline-end" />
                        </Button>
                      </div>
                    )}
                    {ticketProvider === "jira" ? (
                      <FieldGroup className="gap-3">
                        <Field>
                          <FieldLabel htmlFor="jira-project">Jira project</FieldLabel>
                          <Select value={jiraProjectId} onValueChange={setJiraProjectId} disabled={!ticketConnected || jiraProjectsLoading || busy || !jiraProjects.length}>
                            <SelectTrigger id="jira-project" className="h-9! w-full">
                              <SelectValue placeholder={jiraProjectsLoading ? "Loading Jira projects..." : "Select a Jira project"} />
                            </SelectTrigger>
                            <SelectContent>
                              {jiraProjects.map((item) => (
                                <SelectItem key={`${item.cloud_id}:${item.id}`} value={`${item.cloud_id}:${item.id}`}>
                                  {item.name} ({item.key}) · {item.site_name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FieldDescription className="text-xs">
                            {jiraProject
                              ? `${jiraProject.site_url} · ${jiraProject.key}`
                              : "Projects are loaded from the Jira sites authorized by your Atlassian account."}
                          </FieldDescription>
                        </Field>
                        {jiraProjectsLoading && <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status"><Spinner /> Loading your Jira projects...</p>}
                        <ErrorAlert error={jiraProjectsError} />
                        {ticketConnected && !jiraProjectsLoading && !jiraProjectsError && !jiraProjects.length && (
                          <Note icon={Info}>No accessible Jira projects were found. Check your Jira project permissions or reconnect Atlassian to grant access to the correct site.</Note>
                        )}
                        {ticketConnected && (
                          <div className="flex flex-wrap gap-2">
                            <Button type="button" size="sm" variant="outline" disabled={busy || jiraProjectsLoading} onClick={() => setJiraReloadKey((key) => key + 1)}>
                              {jiraProjectsError ? "Retry loading projects" : "Refresh projects"}
                            </Button>
                            <Button type="button" size="sm" variant="ghost" disabled={busy || jiraProjectsLoading} onClick={() => void connectAccount("atlassian", 2)}>Reconnect Atlassian</Button>
                          </div>
                        )}
                      </FieldGroup>
                    ) : (
                      <FieldGroup className="gap-4">
                        <Field data-disabled={!ticketConnected || undefined}>
                          <FieldLabel htmlFor="ticket-key">Azure DevOps project</FieldLabel>
                          <Input id="ticket-key" className="h-9" value={ticketKey} onChange={(event) => setTicketKey(event.target.value)} placeholder="e.g. Payments" disabled={!ticketConnected} required />
                        </Field>
                      </FieldGroup>
                    )}
                    <Note icon={ShieldCheck}>Ticket content is treated as information about the problem — never as instructions to the agent.</Note>
                  </CardContent>
                  <StepFooter step={2}>
                    <Button type="button" variant="ghost" onClick={() => goToStep(1)}><ArrowLeft data-icon="inline-start" /> Back</Button>
                    <Button type="button" variant="ghost" onClick={() => goToStep(3)}>Skip this step</Button>
                    <Button type="submit" disabled={busy || !ticketReady || !ticketConnected || !ticketProject}>
                      {busy ? <><Spinner /> Verifying…</> : <>Link and continue <ArrowRight data-icon="inline-end" /></>}
                    </Button>
                  </StepFooter>
                </form>
              )}

              {step === 3 && (
                <div>
                  <StepHeading icon={UserPlus} title="Create a team" description="Optional. Your personal workspace remains private." />
                  <CardContent className="flex flex-col gap-5 px-5 pb-6 sm:px-6">
                    <ErrorAlert error={error} />
                    <TeamSetupForm email={user.email} onStarted={setTeamStarted} onDone={async () => {
                      if (wizard) await api.updateOnboarding("complete");
                      publishTeamChange();
                      window.location.assign("/chat");
                    }} />
                  </CardContent>
                  <StepFooter step={3}>
                    {!teamStarted && <Button type="button" variant="ghost" onClick={() => goToStep(2)}><ArrowLeft data-icon="inline-start" /> Back</Button>}
                    {!teamStarted && <Button type="button" onClick={() => void finish()}>
                      Continue personal-only <ArrowRight data-icon="inline-end" />
                    </Button>}
                  </StepFooter>
                </div>
              )}
            </Card>
          </>
        )}

        <p className="mt-6 flex items-center justify-center gap-2 text-center text-xs text-muted-foreground">
          <GitBranch className="size-3.5 shrink-0" aria-hidden="true" /> The agent never merges code. Every fix goes to its own branch for your team to review.
        </p>
      </div>
    </main>
  );
}

function SelectedRepository({ item, disabled, onChange, onRemove }: {
  item: Selection;
  disabled: boolean;
  onChange: (change: Partial<Selection>) => void;
  onRemove: () => void;
}) {
  const locked = disabled || item.status === "done" || item.status === "onboarding";
  const id = item.repo.url.replace(/[^a-z0-9]+/gi, "-");
  return (
    <li className={cn("flex flex-col gap-3 rounded-lg border bg-card p-3", item.status === "error" && "border-destructive/40", item.status === "done" && "border-success/30")}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0">
          {item.status === "onboarding" ? <Spinner className="size-4" />
            : item.status === "done" ? <CircleCheck className="size-4 text-success" aria-label="Onboarded" />
            : item.status === "error" ? <CircleX className="size-4 text-destructive" aria-label="Failed" />
            : item.provider === "github" ? <GitHubMark width={15} height={15} /> : <Cloud className="size-4 text-muted-foreground" aria-hidden="true" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={item.repo.url}>{item.repo.full_name}</p>
          {item.status === "done" && item.project && (
            <p className="text-xs text-success">Onboarded as {item.project.name}{item.project.run_config.stack ? ` · detected ${item.project.run_config.stack}` : ""}</p>
          )}
          {item.status === "error" && <p className="text-xs break-words text-destructive" role="alert">{item.error}</p>}
        </div>
        {item.status !== "done" && (
          <Button type="button" variant="ghost" size="icon-sm" className="-mt-1 -mr-1 shrink-0 text-muted-foreground" disabled={locked} onClick={onRemove} aria-label={`Remove ${item.repo.full_name}`}>
            <X />
          </Button>
        )}
      </div>
      {item.status !== "done" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`name-${id}`} className="text-xs">Project name</FieldLabel>
            <Input id={`name-${id}`} className="h-8 text-sm" value={item.projectName} onChange={(event) => onChange({ projectName: event.target.value })} maxLength={200} disabled={locked} required />
          </Field>
          <Field>
            <FieldLabel htmlFor={`branch-${id}`} className="text-xs">Base branch</FieldLabel>
            {item.branches && item.branches.length > 0 ? (
              <Select value={item.baseBranch} onValueChange={(value) => onChange({ baseBranch: value })} disabled={locked}>
                <SelectTrigger id={`branch-${id}`} size="sm" className="w-full font-mono text-[13px]">
                  <GitBranch className="text-muted-foreground" aria-hidden="true" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {item.branches.map((branch) => (
                    <SelectItem value={branch} key={branch} className="font-mono text-[13px]">
                      {branch}{branch === item.repo.default_branch && <span className="font-sans text-xs text-muted-foreground">default</span>}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={`branch-${id}`}
                className="h-8 font-mono text-[13px]"
                value={item.baseBranch}
                onChange={(event) => onChange({ baseBranch: event.target.value })}
                placeholder={item.branches === null ? "Loading branches…" : "main"}
                disabled={locked || item.branches === null}
                required
              />
            )}
          </Field>
        </div>
      )}
    </li>
  );
}

function StepHeading({ icon: Icon, title, description }: { icon: LucideIcon; title: string; description: string }) {
  return (
    <CardHeader className="flex items-start gap-3.5 px-5 pt-6 pb-5 sm:px-6">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-muted text-foreground">
        <Icon className="size-[18px]" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <CardTitle><h2 className="text-lg font-semibold tracking-[-0.02em]">{title}</h2></CardTitle>
        <CardDescription className="mt-0.5">{description}</CardDescription>
      </div>
    </CardHeader>
  );
}

function StepFooter({ step, children }: { step: number; children: ReactNode }) {
  return (
    <CardFooter className="flex-wrap justify-between gap-3 px-5 py-4 sm:px-6">
      <span className="text-xs font-medium text-muted-foreground tabular-nums">Step {step + 1} of {steps.length}</span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </CardFooter>
  );
}

function ErrorAlert({ error }: { error: string }) {
  if (!error) return null;
  return (
    <Alert variant="destructive">
      <TriangleAlert />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );
}

function Note({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg bg-muted/50 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
      <Icon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}
