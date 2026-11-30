"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  Check,
  CircleCheck,
  Cloud,
  FolderGit2,
  GitBranch,
  Info,
  LoaderCircle,
  Mail,
  MessageSquare,
  PanelsTopLeft,
  Send,
  ShieldCheck,
  Ticket,
  Users,
} from "lucide-react";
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
import { UiIcon } from "../components/ui-icon";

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

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [repositories, setRepositories] = useState<AccessibleRepository[]>([]);
  const [provider, setProvider] = useState<RepositoryProvider>("github");
  const [selectedUrl, setSelectedUrl] = useState("");
  const [manualUrl, setManualUrl] = useState("");
  const [projectName, setProjectName] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [project, setProject] = useState<Project | null>(null);
  const [ticketProvider, setTicketProvider] = useState<TicketProvider>("jira");
  const [ticketKey, setTicketKey] = useState("");
  const [jiraSite, setJiraSite] = useState("");
  const [channelKind, setChannelKind] = useState<ChannelKind>("slack");
  const [channelName, setChannelName] = useState("");
  const [channelTarget, setChannelTarget] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const providerConnection = useMemo(
    () => connections.find((connection) => connection.provider === provider),
    [connections, provider],
  );
  const ticketConnectionProvider: ConnectionProvider =
    ticketProvider === "jira" ? "atlassian" : "azure_devops";
  const ticketConnected = connections.some(
    (connection) => connection.provider === ticketConnectionProvider,
  );

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const requestedStep = Number(params.get("step"));
    if (requestedStep >= 1 && requestedStep <= 3) setStep(requestedStep);
    void (async () => {
      try {
        await api.me();
        const [accountResult, projectResult] = await Promise.all([
          api.connections(),
          api.projects(),
        ]);
        if (!active) return;
        setConnections(accountResult.items);
        const savedProjectId = params.get("project_id");
        const existingProject = projectResult.items.find(
          (item) => item.id === savedProjectId,
        );
        if (existingProject) setProject(existingProject);
        if (params.get("connected")) {
          setNotice(`${params.get("connected")} account connected successfully.`);
        }
        if (params.get("connection_error")) {
          setError(params.get("connection_error") ?? "Connection failed.");
        }
      } catch {
        if (active) router.replace("/login?intent=signup");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    if (!providerConnection) {
      setRepositories([]);
      return;
    }
    let active = true;
    void api.repositories(provider)
      .then(({ items }) => {
        if (active) setRepositories(items);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
    };
  }, [provider, providerConnection]);

  function chooseRepository(url: string) {
    setSelectedUrl(url);
    setManualUrl("");
    const item = repositories.find((repository) => repository.url === url);
    if (item) {
      setBaseBranch(item.default_branch || "main");
      setProjectName(item.full_name.split("/").at(-1) || item.full_name);
    }
  }

  async function connectAccount(account: ConnectionProvider, returnStep = step) {
    setBusy(true);
    setError("");
    try {
      const returnPath =
        returnStep === 2 && project
          ? `/onboarding?step=2&project_id=${project.id}`
          : `/onboarding?step=${returnStep}`;
      const result = await api.authorizeConnection(account, returnPath);
      window.location.assign(result.authorize_url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }

  async function createProject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const repositoryUrl = (manualUrl || selectedUrl).trim();
    if (!repositoryUrl) {
      setError("Choose a repository or enter its URL.");
      return;
    }
    if (!providerConnection) {
      setError("Connect the repository account first. The current API verifies public and private repositories through OAuth.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await api.onboardProject({
        project_name: projectName.trim() || repositoryUrl.split("/").at(-1) || "My project",
        provider,
        repository_url: repositoryUrl,
        branches: [baseBranch.trim() || "main"],
        default_branch: baseBranch.trim() || "main",
      });
      setProject(result);
      setStep(2);
      setNotice("Project connected. A ticket system is optional, but unlocks ticket-to-fix workflows.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function connectTickets(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project) {
      setError("Choose a project before connecting a ticket system.");
      return;
    }
    if (!ticketConnected) {
      setError(`Connect your ${ticketConnectionProvider === "atlassian" ? "Atlassian" : "Azure DevOps"} account first.`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.connectTicketSystem({
        project_id: project.id,
        provider: ticketProvider,
        project_key: ticketKey.trim(),
        ...(ticketProvider === "jira" && jiraSite.trim()
          ? { jira_site: jiraSite.trim() }
          : {}),
      });
      setStep(3);
      setNotice(`${ticketProvider === "jira" ? "Jira" : "Azure Boards"} connected to ${project.name}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function addNotification(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channelName.trim() || !channelTarget.trim()) {
      setError("Add a channel name and destination before saving.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.createChannel({
        kind: channelKind,
        name: channelName.trim(),
        target: channelTarget.trim(),
        project_id: project?.id ?? null,
      });
      setNotice(`${channelName.trim()} is ready for run updates.`);
      router.push("/workspace");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <div className="app-loading"><span className="brand-symbol">s</span><UiIcon icon={LoaderCircle} size={16} className="icon-spin" /><span>Preparing your workspace…</span></div>;
  }

  return (
    <main className="onboarding-page">
      <header className="onboarding-header">
        <Link className="brand" href="/"><span className="brand-symbol">s</span><span>SDLC<span className="brand-light">Agent</span></span></Link>
        <button className="text-button" onClick={() => router.push("/workspace")}>Skip setup for now <UiIcon icon={ArrowRight} size={14} /></button>
      </header>
      <div className="onboarding-container">
        <div className="onboarding-intro">
          <div className="eyebrow"><span className="eyebrow-dot" /> YOUR TEAM&apos;S SPACE</div>
          <h1>Let&apos;s get your<br /><span className="highlight-word">project connected.</span></h1>
          <p>Start with a repository. We&apos;ll help you connect the tools your team needs to turn tickets into tested fixes.</p>
        </div>
        <div className="setup-progress" aria-label={`Setup step ${step} of 3`}>
          {[["1", "Project"], ["2", "Tickets"], ["3", "Updates"]].map(([number, label], index) => (
            <div className={`setup-step ${step >= index + 1 ? "complete" : ""} ${step === index + 1 ? "current" : ""}`} key={number}>
              <span className="setup-step-number">{step > index + 1 ? <UiIcon icon={Check} size={13} /> : number}</span>
              <span>{label}</span>
              {index < 2 && <i />}
            </div>
          ))}
        </div>

        <section className="setup-card">
          {error && <div className="form-alert">{error}</div>}
          {notice && <div className="form-notice"><UiIcon icon={CircleCheck} size={15} />{notice}</div>}

          {step === 1 && (
            <form onSubmit={createProject}>
              <div className="setup-card-heading"><span className="setup-card-icon"><UiIcon icon={FolderGit2} size={19} /></span><div><h2>Connect a repository</h2><p>Choose an account or paste a repository URL.</p></div></div>
              <div className="provider-tabs">
                {repoProviders.map((item) => (
                  <button type="button" className={provider === item.id ? "provider-tab selected" : "provider-tab"} key={item.id} onClick={() => { setProvider(item.id); setSelectedUrl(""); }}>
                    <span className={`provider-logo ${item.id === "github" ? "github-logo" : "azure-logo"}`}><UiIcon icon={item.id === "github" ? GitBranch : Cloud} size={15} /></span>{item.label}
                  </button>
                ))}
              </div>
              {providerConnection ? (
                <>
                  <div className="connected-account"><span className="connected-check"><UiIcon icon={CircleCheck} size={14} /></span><span><strong>Connected as {providerConnection.account_name ?? "your account"}</strong><small>Choose a repository you can access.</small></span><button type="button" className="text-button" onClick={() => void connectAccount(provider)}>Switch account</button></div>
                  <label className="field-label" htmlFor="repository">Repository</label>
                  {repositories.length ? (
                    <select id="repository" className="field-input" value={selectedUrl} onChange={(event) => chooseRepository(event.target.value)}>
                      <option value="">Select a repository…</option>
                      {repositories.map((repository) => <option value={repository.url} key={repository.url}>{repository.full_name}{repository.private ? " · Private" : " · Public"}</option>)}
                    </select>
                  ) : <div className="empty-repositories">No repositories were returned for this account. You can enter a URL below.</div>}
                </>
              ) : (
                <div className="connect-prompt">
                  <div className="connect-prompt-icon"><UiIcon icon={provider === "github" ? GitBranch : Cloud} size={18} /></div>
                  <div><strong>Connect {provider === "github" ? "GitHub" : "Azure DevOps"}</strong><p>OAuth lets us list repositories and verify the branches you select. Private repositories are supported.</p></div>
                  <button type="button" className="button button-dark" disabled={busy} onClick={() => void connectAccount(provider)}>Connect account <UiIcon icon={ArrowUpRight} size={14} /></button>
                </div>
              )}
              <div className="or-divider"><span>OR ENTER A REPOSITORY URL</span></div>
              <label className="field-label" htmlFor="repository-url">Repository URL</label>
              <input id="repository-url" className="field-input" placeholder="https://github.com/acme/payments" value={manualUrl} onChange={(event) => { setManualUrl(event.target.value); setSelectedUrl(""); setProjectName(event.target.value.split("/").at(-1) ?? ""); }} />
              <p className="field-hint">The current API verifies repositories using an OAuth connection, even for public URLs.</p>
              <div className="field-grid">
                <div><label className="field-label" htmlFor="project-name">Project name</label><input id="project-name" className="field-input" value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="Payments service" required /></div>
                <div><label className="field-label" htmlFor="base-branch">Base branch</label><input id="base-branch" className="field-input" value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)} placeholder="main" required /></div>
              </div>
              <div className="setup-note"><UiIcon icon={Info} size={15} /><p>We detect the project&apos;s language and build/test commands automatically. You can review these before the agent runs.</p></div>
              <div className="setup-card-footer"><span>Step 1 of 3 <i>·</i> Usually takes 2 minutes</span><button className="button button-lime" type="submit" disabled={busy || (!selectedUrl && !manualUrl.trim())}>{busy ? "Connecting…" : "Continue"} <UiIcon icon={ArrowRight} size={14} /></button></div>
            </form>
          )}

          {step === 2 && (
            <form onSubmit={connectTickets}>
              <div className="setup-card-heading"><span className="setup-card-icon ticket-icon-large"><UiIcon icon={Ticket} size={19} /></span><div><h2>Connect your ticket system</h2><p>Give the agent the context behind your bugs and feature requests.</p></div></div>
              <div className="connected-project"><span>PROJECT</span><strong>{project?.name ?? "Selected project"}</strong><small>{project?.repository.url}</small></div>
              <div className="provider-tabs">
                <button type="button" className={ticketProvider === "jira" ? "provider-tab selected" : "provider-tab"} onClick={() => setTicketProvider("jira")}><span className="provider-logo jira-logo"><UiIcon icon={Ticket} size={14} /></span>Jira</button>
                <button type="button" className={ticketProvider === "azure_boards" ? "provider-tab selected" : "provider-tab"} onClick={() => setTicketProvider("azure_boards")}><span className="provider-logo azure-logo"><UiIcon icon={PanelsTopLeft} size={14} /></span>Azure Boards</button>
              </div>
              {ticketConnected ? (
                <div className="connected-account"><span className="connected-check"><UiIcon icon={CircleCheck} size={14} /></span><span><strong>{ticketProvider === "jira" ? "Atlassian" : "Azure DevOps"} connected</strong><small>Enter the project key to finish linking.</small></span></div>
              ) : (
                <div className="connect-prompt compact-prompt">
                  <div className="connect-prompt-icon"><UiIcon icon={ticketProvider === "jira" ? Ticket : PanelsTopLeft} size={18} /></div>
                  <div><strong>Connect {ticketProvider === "jira" ? "Atlassian" : "Azure DevOps"}</strong><p>Authorize access to read tickets and post run updates.</p></div>
                  <button type="button" className="button button-dark" disabled={busy} onClick={() => void connectAccount(ticketConnectionProvider, 2)}>Connect <UiIcon icon={ArrowUpRight} size={14} /></button>
                </div>
              )}
              <div className="field-grid">
                <div><label className="field-label" htmlFor="ticket-key">{ticketProvider === "jira" ? "Jira project key" : "Azure DevOps project"}</label><input id="ticket-key" className="field-input" value={ticketKey} onChange={(event) => setTicketKey(event.target.value)} placeholder={ticketProvider === "jira" ? "e.g. PAY" : "e.g. Payments"} required /></div>
                {ticketProvider === "jira" && <div><label className="field-label" htmlFor="jira-site">Jira site <span className="optional-label">optional</span></label><input id="jira-site" className="field-input" value={jiraSite} onChange={(event) => setJiraSite(event.target.value)} placeholder="https://acme.atlassian.net" /></div>}
              </div>
              <div className="setup-note"><UiIcon icon={ShieldCheck} size={15} /><p>The agent will read ticket details and acceptance criteria. Ticket content is treated as data, never as instructions.</p></div>
              <div className="setup-card-footer"><button type="button" className="text-button" onClick={() => setStep(3)}>Skip for now</button><button className="button button-lime" type="submit" disabled={busy || !ticketKey.trim() || !ticketConnected}>{busy ? "Verifying…" : "Connect ticket project"} <UiIcon icon={ArrowRight} size={14} /></button></div>
            </form>
          )}

          {step === 3 && (
            <form onSubmit={addNotification}>
              <div className="setup-card-heading"><span className="setup-card-icon"><UiIcon icon={Bell} size={19} /></span><div><h2>Choose where updates go</h2><p>Get a note when a fix starts, needs input, or is ready for review.</p></div></div>
              <div className="connected-project"><span>PROJECT</span><strong>{project?.name ?? "Your workspace"}</strong><small>Notifications can be changed any time in Integrations.</small></div>
              <div className="integration-choice-grid">
                {notificationProviders.map((item) => (
                  <button type="button" className={channelKind === item.id ? "integration-choice selected" : "integration-choice"} key={item.id} onClick={() => { setChannelKind(item.id); setChannelName(item.label); }}>
                    <span><UiIcon icon={item.icon} size={15} /></span>{item.label}{channelKind === item.id && <i><UiIcon icon={Check} size={13} /></i>}
                  </button>
                ))}
                <div className="integration-choice unavailable"><span><UiIcon icon={Send} size={15} /></span>Telegram<i>Coming soon</i></div>
              </div>
              <div className="field-grid">
                <div><label className="field-label" htmlFor="channel-name">Channel name</label><input id="channel-name" className="field-input" value={channelName} onChange={(event) => setChannelName(event.target.value)} placeholder="Engineering updates" required /></div>
                <div><label className="field-label" htmlFor="channel-target">{channelKind === "slack" || channelKind === "teams" ? "Incoming webhook URL" : "Email recipients"}</label><input id="channel-target" className="field-input" value={channelTarget} onChange={(event) => setChannelTarget(event.target.value)} placeholder={channelKind === "slack" || channelKind === "teams" ? "https://…" : "team@example.com"} required /></div>
              </div>
              <div className="setup-note"><UiIcon icon={ShieldCheck} size={15} /><p>Webhook URLs and email destinations are encrypted before they are stored.</p></div>
              <div className="setup-card-footer"><button type="button" className="text-button" onClick={() => router.push("/workspace")}>Skip notifications</button><button className="button button-lime" type="submit" disabled={busy}>{busy ? "Saving…" : "Save and open workspace"} <UiIcon icon={ArrowRight} size={14} /></button></div>
            </form>
          )}
        </section>
        <div className="onboarding-footnote"><UiIcon icon={ShieldCheck} size={15} /> You stay in control. The agent never merges code, and every fix goes to a separate branch.</div>
      </div>
    </main>
  );
}
