"use client";

import { useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  Cable,
  Check,
  Cloud,
  GitBranch,
  Mail,
  MessageSquare,
  Send,
  Ticket,
  Users,
  X,
} from "lucide-react";
import {
  api,
  type ChannelKind,
  type Connection,
  type ConnectionProvider,
  type NotificationChannel,
  type Project,
} from "@/lib/api";
import { UiIcon } from "../../components/ui-icon";

const accountProviders: Array<{ id: ConnectionProvider; name: string; detail: string; icon: LucideIcon }> = [
  { id: "github", name: "GitHub", detail: "Browse repositories and prepare feature branches.", icon: GitBranch },
  { id: "azure_devops", name: "Azure DevOps", detail: "Connect Azure Repos and Azure Boards.", icon: Cloud },
  { id: "atlassian", name: "Atlassian", detail: "Read Jira issues and keep ticket updates in sync.", icon: Ticket },
];

const channelTypes: Array<{ id: ChannelKind; name: string; detail: string; icon: LucideIcon }> = [
  { id: "slack", name: "Slack", detail: "Incoming webhook", icon: MessageSquare },
  { id: "teams", name: "Microsoft Teams", detail: "Workflows webhook", icon: Users },
  { id: "outlook", name: "Outlook", detail: "Email recipients", icon: Mail },
  { id: "gmail", name: "Gmail", detail: "Email recipients", icon: Mail },
];

export default function IntegrationsPage() {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [kind, setKind] = useState<ChannelKind>("slack");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const [connectionResult, channelResult, projectResult] = await Promise.all([
      api.connections(),
      api.channels(),
      api.projects(),
    ]);
    setConnections(connectionResult.items);
    setChannels(channelResult.items);
    setProjects(projectResult.items);
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  async function connect(provider: ConnectionProvider) {
    setBusy(true);
    setError("");
    try {
      const { authorize_url } = await api.authorizeConnection(provider, "/integrations");
      window.location.assign(authorize_url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }

  async function disconnect(provider: ConnectionProvider) {
    setBusy(true);
    setError("");
    try {
      await api.deleteConnection(provider);
      setNotice(`${accountProviders.find((item) => item.id === provider)?.name ?? provider} disconnected.`);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function saveChannel(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.createChannel({ kind, name: name.trim(), target: target.trim(), project_id: projectId || null });
      setName("");
      setTarget("");
      setNotice("Notification destination saved. Send a test to verify it.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function testChannel(channel: NotificationChannel) {
    setBusy(true);
    setError("");
    try {
      await api.testChannel(channel.id);
      setNotice(`Test message sent to ${channel.name}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function removeChannel(channel: NotificationChannel) {
    setBusy(true);
    setError("");
    try {
      await api.deleteChannel(channel.id);
      setNotice(`${channel.name} removed.`);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const connected = (provider: ConnectionProvider) =>
    connections.find((connection) => connection.provider === provider);

  return (
    <div className="page-stack">
      <div className="page-heading-row"><div><span className="section-overline">YOUR TOOLCHAIN</span><h1>Integrations</h1><p>Connect repositories, ticket systems and the places your team gets updates.</p></div></div>
      {error && <div className="form-alert">{error}</div>}
      {notice && <div className="form-notice"><UiIcon icon={Check} size={15} />{notice}</div>}

      <section className="integration-section">
        <div className="section-title-row"><div><span className="section-overline">ACCOUNTS</span><h2><UiIcon icon={Cable} size={18} /> Connected tools</h2></div><span className="subtle-count">{connections.length} connected</span></div>
        <div className="account-grid">
          {accountProviders.map((provider) => {
            const connection = connected(provider.id);
            return (
              <article className="account-card" key={provider.id}>
                <span className={`account-logo logo-${provider.id}`}><UiIcon icon={provider.icon} size={17} /></span>
                <div className="account-copy"><strong>{provider.name}</strong><p>{provider.detail}</p></div>
                {connection ? (
                  <div className="account-status"><span className="connected-check"><UiIcon icon={Check} size={13} /></span><strong>{connection.account_name ?? "Connected"}</strong><button className="text-button small-text-button" disabled={busy} onClick={() => void disconnect(provider.id)}>Disconnect</button></div>
                ) : <button className="button button-outline" disabled={busy} onClick={() => void connect(provider.id)}>Connect <UiIcon icon={ArrowUpRight} size={14} /></button>}
              </article>
            );
          })}
        </div>
      </section>

      <section className="integration-section">
        <div className="section-title-row"><div><span className="section-overline">RUN UPDATES</span><h2><UiIcon icon={Bell} size={18} /> Notification destinations</h2></div></div>
        <div className="notification-layout">
          <div className="notification-list">
            {channels.length ? channels.map((channel) => (
              <article className="notification-channel" key={channel.id}>
                <span className={`channel-glyph channel-${channel.kind}`}><UiIcon icon={channel.kind === "slack" ? MessageSquare : channel.kind === "teams" ? Users : Mail} size={16} /></span>
                <div><strong>{channel.name}</strong><small>{channel.kind} · {channel.project_id ? projects.find((project) => project.id === channel.project_id)?.name ?? "Project" : "All projects"}</small></div>
                <button className="text-button" disabled={busy} onClick={() => void testChannel(channel)}>Send test <UiIcon icon={Send} size={13} /></button>
                <button className="icon-button remove-channel" disabled={busy} onClick={() => void removeChannel(channel)} aria-label={`Remove ${channel.name}`}><UiIcon icon={X} size={14} /></button>
              </article>
            )) : <div className="empty-panel slim-empty">No notification destinations configured yet.</div>}
            <div className="telegram-note"><UiIcon icon={Send} size={15} /><div><strong>Telegram</strong><small>Not available in the backend yet</small></div><span className="coming-pill">COMING SOON</span></div>
          </div>
          <form className="channel-form" onSubmit={saveChannel}>
            <span className="section-overline">ADD A DESTINATION</span>
            <label className="field-label" htmlFor="channel-type">Channel type</label>
            <select id="channel-type" className="field-input" value={kind} onChange={(event) => setKind(event.target.value as ChannelKind)}>{channelTypes.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select>
            <label className="field-label" htmlFor="channel-name">Name</label>
            <input id="channel-name" className="field-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="Engineering updates" required />
            <label className="field-label" htmlFor="channel-target">{kind === "slack" || kind === "teams" ? "Webhook URL" : "Email recipients"}</label>
            <input id="channel-target" className="field-input" value={target} onChange={(event) => setTarget(event.target.value)} placeholder={kind === "slack" || kind === "teams" ? "https://…" : "team@example.com"} required />
            {projects.length > 0 && <><label className="field-label" htmlFor="channel-project">Apply to</label><select id="channel-project" className="field-input" value={projectId} onChange={(event) => setProjectId(event.target.value)}><option value="">All projects</option>{projects.map((project) => <option value={project.id} key={project.id}>{project.name}</option>)}</select></>}
            <p className="field-hint">Destinations are encrypted. You can send a test message after saving.</p>
            <button className="button button-dark full-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save destination"} <UiIcon icon={ArrowRight} size={14} /></button>
          </form>
        </div>
      </section>
      <div className="info-banner"><span><UiIcon icon={Check} size={16} /></span><p>OAuth tokens and notification destinations are encrypted at rest. The agent sandbox receives no account credentials.</p></div>
    </div>
  );
}
