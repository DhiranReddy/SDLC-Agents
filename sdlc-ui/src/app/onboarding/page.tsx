"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Check,
  CircleCheck,
  Cloud,
  FolderGit2,
  GitBranch,
  Info,
  Link2,
  Lock,
  Mail,
  MessageSquare,
  PanelsTopLeft,
  Send,
  ShieldCheck,
  Ticket,
  TriangleAlert,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  type AccessibleRepository,
  type ChannelKind,
  type Connection,
  type ConnectionProvider,
  type Project,
  type RepositoryProvider,
  type TicketProvider,
} from "@/lib/api";
import { providerName } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GitHubMark } from "../components/brand-marks";
import { RepositoryPicker } from "../components/repository-picker";
import { Logo, LogoMark } from "../components/ui";

const repoProviders: Array<{ id: RepositoryProvider; label: string }> = [
  { id: "github", label: "GitHub" },
  { id: "azure_devops", label: "Azure DevOps" },
];

const notificationProviders: Array<{ id: ChannelKind; label: string; icon: LucideIcon }> = [
  { id: "slack", label: "Slack", icon: MessageSquare },
  { id: "teams", label: "Microsoft Teams", icon: Users },
  { id: "outlook", label: "Outlook email", icon: Mail },
  { id: "gmail", label: "Gmail", icon: Mail },
];

const steps = ["Repository", "Tickets", "Updates"] as const;

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [provider, setProvider] = useState<RepositoryProvider>("github");
  const [repositories, setRepositories] = useState<AccessibleRepository[]>([]);
  const [repoMeta, setRepoMeta] = useState<{ truncated: boolean; manage_access_url: string | null }>({ truncated: false, manage_access_url: null });
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedRepo, setSelectedRepo] = useState<AccessibleRepository | null>(null);
  const [useManualUrl, setUseManualUrl] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [description, setDescription] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const [ticketProvider, setTicketProvider] = useState<TicketProvider>("jira");
  const [ticketKey, setTicketKey] = useState("");
  const [jiraSite, setJiraSite] = useState("");
  const [channelKind, setChannelKind] = useState<ChannelKind>("slack");
  const [channelName, setChannelName] = useState("Slack");
  const [channelTarget, setChannelTarget] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const providerConnection = useMemo(
    () => connections.find((connection) => connection.provider === provider),
    [connections, provider],
  );
  const ticketConnectionProvider: ConnectionProvider = ticketProvider === "jira" ? "atlassian" : "azure_devops";
  const ticketConnected = connections.some((connection) => connection.provider === ticketConnectionProvider);
  const repositoryUrl = (useManualUrl ? manualUrl : selectedRepo?.url ?? "").trim();

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const requestedStep = Number(params.get("step"));
    if (requestedStep >= 1 && requestedStep <= 3) setStep(requestedStep);
    const requestedProvider = params.get("provider");
    if (requestedProvider === "github" || requestedProvider === "azure_devops") setProvider(requestedProvider);
    void (async () => {
      try {
        await api.me();
        const [accountResult, projectResult] = await Promise.all([api.connections(), api.projects()]);
        if (!active) return;
        setConnections(accountResult.items);
        const existingProject = projectResult.items.find((item) => item.id === params.get("project_id"));
        if (existingProject) setProject(existingProject);
        const connected = params.get("connected");
        if (connected) {
          toast.success(`${providerName[connected] ?? connected} connected`, {
            description: connected === "github" || connected === "azure_devops" ? "Pick a repository below." : "You can finish linking now.",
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
      } catch {
        if (active) router.replace("/login?intent=signup&redirect_to=/onboarding");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    setSelectedRepo(null);
    setBranches([]);
    if (!providerConnection) {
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
  }, [provider, providerConnection, reloadKey]);

  const loadBranches = useCallback(async (url: string, preferred: string | null) => {
    setBranchesLoading(true);
    try {
      const result = await api.branches(provider, url);
      setBranches(result.items);
      setBaseBranch(preferred && result.items.includes(preferred) ? preferred : result.default_branch ?? result.items[0] ?? "");
    } catch {
      // Fall back to typing the branch; the server verifies it when the project is saved.
      setBranches([]);
      setBaseBranch(preferred ?? "main");
    } finally {
      setBranchesLoading(false);
    }
  }, [provider]);

  function chooseRepository(repository: AccessibleRepository) {
    setSelectedRepo(repository);
    setError("");
    setProjectName(repository.full_name.split("/").at(-1) || repository.full_name);
    setDescription(repository.description ?? "");
    setBaseBranch(repository.default_branch ?? "");
    void loadBranches(repository.url, repository.default_branch);
  }

  function manualUrlChanged(value: string) {
    setManualUrl(value);
    setBranches([]);
    const name = value.trim().replace(/\.git$/, "").split("/").filter(Boolean).at(-1);
    if (name && !name.includes(":")) setProjectName(name);
  }

  async function connectAccount(account: ConnectionProvider, returnStep = step) {
    setBusy(true);
    setError("");
    try {
      const returnPath = returnStep === 2 && project
        ? `/onboarding?step=2&project_id=${project.id}`
        : `/onboarding?step=${returnStep}`;
      const result = await api.authorizeConnection(account, returnPath);
      window.location.assign(result.authorize_url);
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }

  async function createProject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!repositoryUrl) {
      setError("Choose a repository first.");
      return;
    }
    const branch = baseBranch.trim();
    if (!branch) {
      setError("Choose the base branch fixes should start from.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await api.onboardProject({
        project_name: projectName.trim() || repositoryUrl.split("/").at(-1) || "My project",
        description: description.trim() || undefined,
        provider,
        repository_url: repositoryUrl,
        branches: [branch],
        default_branch: branch,
      });
      setProject(result);
      setStep(2);
      toast.success(`${result.name} is connected${result.run_config.stack ? ` · detected ${result.run_config.stack}` : ""}.`);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  async function connectTickets(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project) {
      setError("Connect a repository before linking a ticket system.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.connectTicketSystem({
        project_id: project.id,
        provider: ticketProvider,
        project_key: ticketKey.trim(),
        ...(ticketProvider === "jira" && jiraSite.trim() ? { jira_site: jiraSite.trim() } : {}),
      });
      setStep(3);
      toast.success(`${providerName[ticketProvider]} is linked to ${project.name}.`);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  async function addNotification(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channelName.trim() || !channelTarget.trim()) {
      setError("Add a name and destination, or skip this step.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.createChannel({ kind: channelKind, name: channelName.trim(), target: channelTarget.trim(), project_id: project?.id ?? null });
      router.push("/workspace");
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
    }
  }

  function goToStep(next: number) {
    setError("");
    setStep(next);
  }

  if (loading) {
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-4 bg-background text-sm text-muted-foreground" role="status">
        <LogoMark size={40} className="animate-pulse" />
        <span>Preparing your workspace…</span>
      </div>
    );
  }

  const providerLabel = providerName[provider];

  return (
    <main className="min-h-svh bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-5 sm:px-8">
          <Logo />
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => router.push("/workspace")}>
            {project ? "Finish later" : "Skip for now"} <ArrowRight data-icon="inline-end" />
          </Button>
        </div>
      </header>

      <div className="mx-auto w-full max-w-2xl px-5 pt-10 pb-16 sm:px-8 sm:pt-14">
        <div className="animate-fade-up">
          <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            <span className="size-1.5 rounded-full bg-brand-accent" /> Set up your workspace
          </p>
          <h1 className="mt-4 text-3xl leading-[1.1] font-semibold tracking-[-0.035em] text-foreground sm:text-4xl">
            Let&apos;s connect<br /><span className="text-brand-accent">your first project.</span>
          </h1>
          <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-muted-foreground">
            Pick a repository the agent should work on. Ticket tracking and team updates are optional — you can add them now or later.
          </p>
        </div>

        <ol className="mt-10 flex items-center" aria-label={`Setup step ${step} of 3`}>
          {steps.map((label, index) => {
            const number = index + 1;
            const done = step > number;
            const current = step === number;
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
                    {done ? <Check className="size-3.5" aria-hidden="true" /> : number}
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
            <form onSubmit={createProject}>
              <StepHeading icon={FolderGit2} title="Choose a repository" description="Public and private repositories from your connected account." />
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

                {providerConnection ? (
                  <>
                    <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3.5 py-2.5">
                      <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">Connected as {providerConnection.account_name ?? "your account"}</span>
                        <span className="block text-xs text-muted-foreground">{provider === "github" ? "Private repositories are included." : "Repositories from all your organizations."}</span>
                      </span>
                      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void connectAccount(provider)}>Switch account</Button>
                    </div>

                    {useManualUrl ? (
                      <Field>
                        <FieldLabel htmlFor="repository-url">Repository URL</FieldLabel>
                        <Input
                          id="repository-url"
                          className="h-9"
                          placeholder={provider === "github" ? "https://github.com/acme/payments" : "https://dev.azure.com/acme/Payments/_git/api"}
                          value={manualUrl}
                          onChange={(event) => manualUrlChanged(event.target.value)}
                          onBlur={() => { if (manualUrl.trim()) void loadBranches(manualUrl.trim(), null); }}
                          autoFocus
                        />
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
                          selectedUrl={selectedRepo?.url ?? ""}
                          manageAccessUrl={repoMeta.manage_access_url}
                          truncated={repoMeta.truncated}
                          onSelect={chooseRepository}
                          onRefresh={() => setReloadKey((value) => value + 1)}
                          onReconnect={() => void connectAccount(provider)}
                        />
                        <Button type="button" variant="link" size="sm" className="h-auto w-fit px-0 text-muted-foreground" onClick={() => { setUseManualUrl(true); setSelectedRepo(null); }}>
                          <Link2 /> Enter a repository URL instead
                        </Button>
                      </div>
                    )}

                    {repositoryUrl && (
                      <div className="flex flex-col gap-4 rounded-xl border bg-muted/30 p-4 animate-in fade-in slide-in-from-bottom-1">
                        <p className="text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">Project details</p>
                        <FieldGroup className="gap-4">
                          <div className="grid gap-4 sm:grid-cols-2">
                            <Field>
                              <FieldLabel htmlFor="project-name">Project name</FieldLabel>
                              <Input id="project-name" className="h-9 bg-card" value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="Payments service" required maxLength={200} />
                            </Field>
                            <Field>
                              <FieldLabel htmlFor="base-branch">Base branch</FieldLabel>
                              {branches.length ? (
                                <Select value={baseBranch} onValueChange={setBaseBranch}>
                                  <SelectTrigger id="base-branch" className="h-9! w-full bg-card font-mono text-[13px]">
                                    <GitBranch className="text-muted-foreground" aria-hidden="true" />
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {branches.map((branch) => <SelectItem value={branch} key={branch} className="font-mono text-[13px]">{branch}</SelectItem>)}
                                  </SelectContent>
                                </Select>
                              ) : (
                                <Input id="base-branch" className="h-9 bg-card font-mono text-[13px]" value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)} placeholder={branchesLoading ? "Loading branches…" : "main"} disabled={branchesLoading} required />
                              )}
                            </Field>
                          </div>
                          <FieldDescription className="-mt-2 text-xs">Fix branches are created from the base branch, and pull requests target it.</FieldDescription>
                          <Field>
                            <FieldLabel htmlFor="project-description">Description <Badge variant="secondary" className="text-[10px] font-normal">optional</Badge></FieldLabel>
                            <Input id="project-description" className="h-9 bg-card" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What this codebase does, in a sentence" maxLength={2000} />
                          </Field>
                        </FieldGroup>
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
                        ? "We'll list every repository you can access — public and private, personal and organization — so you can pick one. Access is used to read code and push fix branches; the agent never merges."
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

                <Note icon={Info}>We&apos;ll detect the language and the install, build, lint and test commands from the repository automatically.</Note>
              </CardContent>
              <StepFooter step={1}>
                <Button type="submit" disabled={busy || !repositoryUrl || !baseBranch.trim() || branchesLoading}>
                  {busy ? <><Spinner /> Checking repository…</> : <>Connect repository <ArrowRight data-icon="inline-end" /></>}
                </Button>
              </StepFooter>
            </form>
          )}

          {step === 2 && (
            <form onSubmit={connectTickets}>
              <StepHeading icon={Ticket} title="Link a ticket system" description="Let the agent read bug reports and acceptance criteria, and post progress back to the ticket." />
              <CardContent className="flex flex-col gap-5 px-5 pb-6 sm:px-6">
                <ErrorAlert error={error} />
                {project && (
                  <ProjectSummary label="Project" title={project.name}>
                    <span className="font-mono">{project.repository.url}</span> · <span className="font-mono">{project.default_branch}</span>
                  </ProjectSummary>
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
                      <span className="block text-xs text-muted-foreground">Enter the project to link.</span>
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
                <FieldGroup className="gap-4">
                  <div className={cn("grid gap-4", ticketProvider === "jira" && "sm:grid-cols-2")}>
                    <Field data-disabled={!ticketConnected || undefined}>
                      <FieldLabel htmlFor="ticket-key">{ticketProvider === "jira" ? "Jira project key" : "Azure DevOps project"}</FieldLabel>
                      <Input id="ticket-key" className="h-9" value={ticketKey} onChange={(event) => setTicketKey(event.target.value)} placeholder={ticketProvider === "jira" ? "e.g. PAY" : "e.g. Payments"} disabled={!ticketConnected} required />
                    </Field>
                    {ticketProvider === "jira" && (
                      <Field data-disabled={!ticketConnected || undefined}>
                        <FieldLabel htmlFor="jira-site">Jira site <Badge variant="secondary" className="text-[10px] font-normal">optional</Badge></FieldLabel>
                        <Input id="jira-site" className="h-9" value={jiraSite} onChange={(event) => setJiraSite(event.target.value)} placeholder="https://acme.atlassian.net" disabled={!ticketConnected} />
                      </Field>
                    )}
                  </div>
                  {ticketProvider === "jira" && <FieldDescription className="-mt-2 text-xs">Only needed if your Atlassian account has access to more than one Jira site.</FieldDescription>}
                </FieldGroup>
                <Note icon={ShieldCheck}>Ticket content is treated as information about the problem — never as instructions to the agent.</Note>
              </CardContent>
              <StepFooter step={2}>
                <Button type="button" variant="ghost" onClick={() => goToStep(3)}>Skip this step</Button>
                <Button type="submit" disabled={busy || !ticketKey.trim() || !ticketConnected}>
                  {busy ? <><Spinner /> Verifying…</> : <>Link ticket project <ArrowRight data-icon="inline-end" /></>}
                </Button>
              </StepFooter>
            </form>
          )}

          {step === 3 && (
            <form onSubmit={addNotification}>
              <StepHeading icon={Bell} title="Choose where updates go" description="Get a message when a fix starts, needs your input, or is ready to test." />
              <CardContent className="flex flex-col gap-5 px-5 pb-6 sm:px-6">
                <ErrorAlert error={error} />
                <ProjectSummary label="Applies to" title={project?.name ?? "All projects in your workspace"}>
                  You can change destinations any time in Integrations.
                </ProjectSummary>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3" role="group" aria-label="Notification destination">
                  {notificationProviders.map((item) => {
                    const selected = channelKind === item.id;
                    const Icon = item.icon;
                    return (
                      <button
                        type="button"
                        key={item.id}
                        aria-pressed={selected}
                        onClick={() => { setChannelKind(item.id); setChannelName(item.label); }}
                        className={cn(
                          "relative flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2.5 text-left text-sm font-medium text-foreground transition-all outline-none",
                          "hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50",
                          selected && "border-primary bg-muted/50 ring-1 ring-primary hover:border-primary",
                        )}
                      >
                        <span className={cn("grid size-7 shrink-0 place-items-center rounded-md transition-colors", selected ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                          <Icon className="size-3.5" aria-hidden="true" />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {selected && <Check className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />}
                      </button>
                    );
                  })}
                  <div className="flex items-center gap-2.5 rounded-lg border border-dashed px-3 py-2.5 text-sm font-medium text-muted-foreground" aria-disabled="true">
                    <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted"><Send className="size-3.5" aria-hidden="true" /></span>
                    <span className="min-w-0 flex-1 truncate">Telegram</span>
                    <Badge variant="outline" className="hidden text-[10px] font-normal sm:inline-flex">Coming soon</Badge>
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="channel-name">Name</FieldLabel>
                    <Input id="channel-name" className="h-9" value={channelName} onChange={(event) => setChannelName(event.target.value)} placeholder="Engineering updates" />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="channel-target">{channelKind === "slack" || channelKind === "teams" ? "Incoming webhook URL" : "Email recipients"}</FieldLabel>
                    <Input id="channel-target" className="h-9" value={channelTarget} onChange={(event) => setChannelTarget(event.target.value)} placeholder={channelKind === "slack" ? "https://hooks.slack.com/services/…" : channelKind === "teams" ? "https://…webhook.office.com/…" : "team@example.com, lead@example.com"} />
                  </Field>
                </div>
                <Note icon={ShieldCheck}>Webhook URLs and email addresses are encrypted before they are stored.</Note>
              </CardContent>
              <StepFooter step={3}>
                <Button type="button" variant="ghost" onClick={() => router.push("/workspace")}>Skip and open workspace</Button>
                <Button type="submit" disabled={busy || !channelTarget.trim()}>
                  {busy ? <><Spinner /> Saving…</> : <>Save and open workspace <ArrowRight data-icon="inline-end" /></>}
                </Button>
              </StepFooter>
            </form>
          )}
        </Card>

        <p className="mt-6 flex items-center justify-center gap-2 text-center text-xs text-muted-foreground">
          <GitBranch className="size-3.5 shrink-0" aria-hidden="true" /> The agent never merges code. Every fix goes to its own branch for your team to review.
        </p>
      </div>
    </main>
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
      <span className="text-xs font-medium text-muted-foreground tabular-nums">Step {step} of 3</span>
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

function ProjectSummary({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border bg-muted/30 px-3.5 py-3">
      <span className="text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">{label}</span>
      <span className="truncate text-sm font-medium text-foreground">{title}</span>
      <span className="truncate text-xs text-muted-foreground">{children}</span>
    </div>
  );
}
