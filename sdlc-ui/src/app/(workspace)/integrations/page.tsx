"use client";

import { useCallback, useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowUpRight,
  Bell,
  BellOff,
  Cable,
  Check,
  CircleAlert,
  Cloud,
  Globe,
  Lock,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Send,
  Server,
  ShieldAlert,
  Ticket,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  type ChannelKind,
  type Connection,
  type ConnectionProvider,
  type GitHubAppStatus,
  type NotificationChannel,
} from "@/lib/api";
import { providerName, relativeTime } from "@/lib/format";
import { MCP_SERVER_NAME, mcpServersApi, type McpServer } from "@/lib/mcp-servers-api";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GitHubMark } from "../../components/brand-marks";
import { IconTile, Page, PageHeader, StatusBadge } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";

const accountProviders: Array<{ id: ConnectionProvider; detail: string; icon: LucideIcon | "github" }> = [
  { id: "github", detail: "Pick from your public and private repositories and push fix branches.", icon: "github" },
  { id: "azure_devops", detail: "Azure Repos for code and Azure Boards for work items.", icon: Cloud },
  { id: "atlassian", detail: "Read Jira issues and acceptance criteria.", icon: Ticket },
];

const channelTypes: Array<{ id: ChannelKind; name: string; icon: LucideIcon; target: string; placeholder: string }> = [
  { id: "slack", name: "Slack", icon: MessageSquare, target: "Incoming webhook URL", placeholder: "https://hooks.slack.com/services/…" },
  { id: "teams", name: "Microsoft Teams", icon: Users, target: "Workflows webhook URL", placeholder: "https://…webhook.office.com/…" },
  { id: "outlook", name: "Outlook", icon: Mail, target: "Email recipients", placeholder: "team@example.com, lead@example.com" },
  { id: "gmail", name: "Gmail", icon: Mail, target: "Email recipients", placeholder: "team@example.com" },
];

const ALL_PROJECTS = "__all__";

export default function IntegrationsPage() {
  const { user, projects, refresh } = useWorkspace();
  const isAdmin = user.permissions.manage_team;
  const [connections, setConnections] = useState<Connection[]>([]);
  const [githubApp, setGithubApp] = useState<GitHubAppStatus | null>(null);
  const [installationId, setInstallationId] = useState("");
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [kind, setKind] = useState<ChannelKind>("slack");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<NotificationChannel | null>(null);

  const load = useCallback(async () => {
    const [connectionResult, channelResult, appResult] = await Promise.all([
      api.connections(), api.channels(), isAdmin ? api.githubApp() : Promise.resolve(null),
    ]);
    setConnections(connectionResult.items);
    setChannels(channelResult.items);
    setGithubApp(appResult);
  }, [isAdmin]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get("connected");
    const connectionError = params.get("connection_error");
    // Defer so the root <Toaster> has subscribed after a full-page OAuth redirect.
    if (connected) window.setTimeout(() => toast.success(`${providerName[connected] ?? connected} connected.`), 0);
    if (connectionError) window.setTimeout(() => toast.error(connectionError), 0);
    if (connected || connectionError) window.history.replaceState(null, "", window.location.pathname);
    void load()
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoaded(true));
  }, [load]);

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    setError("");
    try {
      await work();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy("");
    }
  }

  const connect = (provider: ConnectionProvider) => run(`connect-${provider}`, async () => {
    const { authorize_url } = await api.authorizeConnection(provider, "/integrations");
    window.location.assign(authorize_url);
  });

  const disconnect = (provider: ConnectionProvider) => run(`disconnect-${provider}`, async () => {
    await api.deleteConnection(provider);
    toast.success(`${providerName[provider]} disconnected.`);
    await Promise.all([load(), refresh()]);
  });

  const removeChannel = (channel: NotificationChannel) => run(`delete-${channel.id}`, async () => {
    await api.deleteChannel(channel.id);
    toast.success(`${channel.name} removed.`);
    await load();
  });

  const selected = channelTypes.find((item) => item.id === kind) ?? channelTypes[0];

  return (
    <Page>
      <PageHeader
        eyebrow="Your toolchain"
        title="Integrations"
        description={isAdmin
          ? "Connect where your code and tickets live, and choose where the agent posts updates."
          : "Connect your own accounts. Notification destinations and MCP servers are managed by your team's Super admins."}
      />
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {isAdmin && githubApp && (
        <section aria-labelledby="github-app-heading">
          <Card>
            <CardHeader>
              <CardTitle id="github-app-heading">GitHub App repository access</CardTitle>
              <CardDescription>Use a team installation for new GitHub projects. Existing OAuth projects keep their connection.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {!githubApp.configured ? (
                <p className="text-sm text-muted-foreground">Ask your server administrator to configure the GitHub App ID, slug and private key.</p>
              ) : (
                <>
                  <p className="text-sm">{githubApp.installation
                    ? `Connected to ${githubApp.installation.account_login} (installation ${githubApp.installation.installation_id}). Changing or disconnecting it can interrupt App-backed projects.`
                    : "Connect your GitHub OAuth account first. Install the App, then enter its installation ID from GitHub settings. You must own the GitHub account or organization."}</p>
                  {githubApp.install_url && <a className="text-sm underline" href={githubApp.install_url} target="_blank" rel="noreferrer">Install or manage GitHub App</a>}
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="flex flex-col gap-1">
                      <label className="text-sm font-medium" htmlFor="github-installation-id">Installation ID</label>
                      <Input id="github-installation-id" inputMode="numeric" value={installationId} onChange={(event) => setInstallationId(event.target.value)} placeholder="e.g. 12345678" />
                    </div>
                    <Button disabled={Boolean(busy) || !/^[1-9]\d{0,14}$/.test(installationId)} onClick={() => void run("github-app", async () => {
                      setGithubApp(await api.associateGitHubApp(installationId));
                      setInstallationId("");
                      toast.success("GitHub App installation connected.");
                    })}>Connect installation</Button>
                    {githubApp.installation && <Button variant="outline" disabled={Boolean(busy)} onClick={() => void run("github-app", async () => {
                      await api.removeGitHubApp();
                      setGithubApp(await api.githubApp());
                      toast.success("GitHub App disconnected. Projects using it will stop working until reconnected.");
                    })}>Disconnect</Button>}
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </section>
      )}

      <section className="flex flex-col gap-4" aria-labelledby="accounts-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="accounts-heading" className="flex items-center gap-2 text-base font-semibold"><Cable className="size-4 text-muted-foreground" aria-hidden="true" /> Connected accounts</h2>
          <StatusBadge tone={connections.length ? "success" : "neutral"}>{connections.length} of {accountProviders.length} connected</StatusBadge>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {accountProviders.map((provider) => {
            const connection = connections.find((item) => item.provider === provider.id);
            return (
              <Card key={provider.id} className="transition-shadow hover:shadow-md">
                <CardHeader className="flex items-start gap-3">
                  <IconTile tone="brand" className="size-10">
                    {provider.icon === "github" ? <GitHubMark width={20} height={20} /> : <provider.icon className="size-5" aria-hidden="true" />}
                  </IconTile>
                  <div className="min-w-0 flex-1">
                    <CardTitle>{providerName[provider.id]}</CardTitle>
                    {connection && <p className="truncate text-xs text-muted-foreground">{connection.account_name ?? "Connected"} · {relativeTime(connection.connected_at)}</p>}
                  </div>
                </CardHeader>
                <CardContent className="flex-1">
                  <p className="text-sm text-pretty text-muted-foreground">{provider.detail}</p>
                </CardContent>
                <CardFooter className="justify-between gap-2">
                  {connection ? (
                    <>
                      <StatusBadge tone="success" icon={Check}>Connected</StatusBadge>
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button variant="ghost" size="sm" disabled={Boolean(busy)}>
                            {busy === `disconnect-${provider.id}` && <Spinner data-icon="inline-start" />} Disconnect
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Disconnect {providerName[provider.id]}?</AlertDialogTitle>
                            <AlertDialogDescription>Projects using this account will stop working until it is reconnected.</AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction variant="destructive" onClick={() => void disconnect(provider.id)}>Disconnect</AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </>
                  ) : (
                    <>
                      <StatusBadge>Not connected</StatusBadge>
                      <Button size="sm" disabled={Boolean(busy)} onClick={() => void connect(provider.id)}>
                        {busy === `connect-${provider.id}` ? <Spinner data-icon="inline-start" /> : null} Connect <ArrowUpRight data-icon="inline-end" />
                      </Button>
                    </>
                  )}
                </CardFooter>
              </Card>
            );
          })}
        </div>
      </section>

      <div className={cn("grid items-start gap-6", isAdmin && "lg:grid-cols-2")}>
        <Card className="gap-0 pb-0">
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2"><Bell className="size-4 text-muted-foreground" aria-hidden="true" /> Notification destinations</CardTitle>
            <CardDescription>Where the agent posts when a fix starts, needs input, or is ready.</CardDescription>
            <CardAction><StatusBadge className="tabular-nums">{channels.length}</StatusBadge></CardAction>
          </CardHeader>
          <div className="flex flex-col divide-y">
            {loaded && channels.length === 0 && (
              <div className="flex flex-col items-center gap-2 px-6 py-8 text-center">
                <IconTile icon={BellOff} />
                <p className="max-w-xs text-sm text-muted-foreground">{isAdmin ? "No destinations yet. Add one to hear when a fix starts, needs your input, or is ready to test." : "No destinations yet. Ask a Super admin to add one."}</p>
              </div>
            )}
            {channels.map((channel) => {
              const type = channelTypes.find((item) => item.id === channel.kind);
              const TypeIcon = type?.icon ?? Bell;
              return (
                <Item key={channel.id} className="rounded-none px-4 py-3">
                  <ItemMedia><IconTile icon={TypeIcon} tone="brand" /></ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="max-w-full truncate">{channel.name}</ItemTitle>
                    <ItemDescription className="truncate">
                      {type?.name ?? channel.kind} · {channel.project_id ? projects.find((project) => project.id === channel.project_id)?.name ?? "One project" : "All projects"}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {isAdmin ? (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={Boolean(busy)}
                          onClick={() => void run(`test-${channel.id}`, async () => { await api.testChannel(channel.id); toast.success(`Test message sent to ${channel.name}.`); })}
                        >
                          {busy === `test-${channel.id}` ? <Spinner data-icon="inline-start" /> : <Send data-icon="inline-start" />}
                          {busy === `test-${channel.id}` ? "Sending…" : "Send test"}
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" disabled={Boolean(busy)} aria-label={`More actions for ${channel.name}`}>
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(channel)}>
                              <Trash2 /> Remove
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    ) : (
                      <StatusBadge tone={channel.is_enabled ? "success" : "neutral"}>{channel.is_enabled ? "On" : "Off"}</StatusBadge>
                    )}
                  </ItemActions>
                </Item>
              );
            })}
            <Item className="rounded-none px-4 py-3">
              <ItemMedia><IconTile icon={Send} /></ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>Telegram</ItemTitle>
                <ItemDescription>Telegram notifications are on the way.</ItemDescription>
              </ItemContent>
              <ItemActions><StatusBadge>Coming soon</StatusBadge></ItemActions>
            </Item>
          </div>
        </Card>

        {isAdmin && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Plus className="size-4 text-muted-foreground" aria-hidden="true" /> Add a destination</CardTitle>
              <CardDescription>Send run updates to a chat channel or inbox.</CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void run("save", async () => {
                    await api.createChannel({ kind, name: name.trim() || selected.name, target: target.trim(), project_id: projectId || null });
                    setName("");
                    setTarget("");
                    toast.success("Destination saved. Send a test to make sure it works.");
                    await load();
                  });
                }}
              >
                <FieldGroup>
                  <Field>
                    <FieldLabel id="channel-type-label">Type</FieldLabel>
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      spacing={0}
                      value={kind}
                      onValueChange={(value) => { if (value) setKind(value as ChannelKind); }}
                      aria-labelledby="channel-type-label"
                      className="grid w-full grid-cols-2 sm:flex"
                    >
                      {channelTypes.map((item) => (
                        <ToggleGroupItem key={item.id} value={item.id} className="flex-1 gap-1.5 px-2.5 text-xs data-[state=on]:bg-secondary data-[state=on]:text-foreground">
                          <item.icon className="size-3.5" aria-hidden="true" /> {item.name}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="channel-name">Name</FieldLabel>
                    <Input id="channel-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={`${selected.name} — engineering`} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="channel-target">{selected.target}</FieldLabel>
                    <Input id="channel-target" value={target} onChange={(event) => setTarget(event.target.value)} placeholder={selected.placeholder} required />
                    <FieldDescription className="flex items-center gap-1.5"><Lock className="size-3" aria-hidden="true" /> Webhook URLs and email addresses are encrypted before they are stored.</FieldDescription>
                  </Field>
                  {projects.length > 0 && (
                    <Field>
                      <FieldLabel htmlFor="channel-project">Applies to</FieldLabel>
                      <Select value={projectId || ALL_PROJECTS} onValueChange={(value) => setProjectId(value === ALL_PROJECTS ? "" : value)}>
                        <SelectTrigger id="channel-project" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
                          {projects.map((project) => <SelectItem value={project.id} key={project.id}>{project.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </Field>
                  )}
                  <Button type="submit" className="w-full sm:w-fit" disabled={Boolean(busy) || !target.trim()}>
                    {busy === "save" && <Spinner data-icon="inline-start" />}
                    {busy === "save" ? "Saving…" : "Save destination"}
                  </Button>
                </FieldGroup>
              </form>
            </CardContent>
          </Card>
        )}
      </div>

      <McpServersSection />

      <AlertDialog open={removing !== null} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The agent will stop posting updates to this destination.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { if (removing) void removeChannel(removing); }}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}

interface HeaderRow {
  key: number;
  name: string;
  value: string;
}

let headerKey = 0;
const newHeaderRow = (name = ""): HeaderRow => ({ key: ++headerKey, name, value: "" });
const toolCount = (count: number) => `${count} tool${count === 1 ? "" : "s"}`;

function McpServersSection() {
  const { user } = useWorkspace();
  const isAdmin = user.permissions.manage_team;
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState<McpServer | "new" | null>(null);
  const [removing, setRemoving] = useState<McpServer | null>(null);

  async function load() {
    setServers((await mcpServersApi.list()).items);
  }

  useEffect(() => {
    void load().catch((reason: unknown) => toast.error(reason instanceof Error ? reason.message : String(reason))).finally(() => setLoaded(true));
  }, []);

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    try {
      await work();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy("");
    }
  }

  async function testServer(server: Pick<McpServer, "id" | "name">) {
    const result = await mcpServersApi.test(server.id);
    setServers((current) => current.map((item) => (item.id === server.id ? result.server : item)));
    if (result.ok) toast.success(`Connected to ${server.name}`, { description: `${toolCount(result.tools.length)} available to the agent.` });
    else toast.error(`Could not connect to ${server.name}`, { description: result.error ?? undefined });
  }

  const toggle = (server: McpServer, enabled: boolean) => run(`toggle-${server.id}`, async () => {
    const updated = await mcpServersApi.update(server.id, { is_enabled: enabled });
    setServers((current) => current.map((item) => (item.id === server.id ? updated : item)));
    toast.success(`${server.name} ${enabled ? "enabled" : "switched off"} for chat.`);
  });

  const remove = (server: McpServer) => run(`delete-${server.id}`, async () => {
    await mcpServersApi.remove(server.id);
    toast.success(`${server.name} removed.`);
    await load();
  });

  return (
    <section aria-labelledby="mcp-servers-heading">
      <Card className="gap-0 pb-0">
        <CardHeader className="border-b">
          <CardTitle id="mcp-servers-heading" className="flex items-center gap-2"><Server className="size-4 text-muted-foreground" aria-hidden="true" /> MCP servers</CardTitle>
          <CardDescription>
            Give the chat agent tools from your own systems — Sentry, Datadog, Confluence or internal services — alongside the built-in SDLC platform server.
          </CardDescription>
          <CardAction>
            {isAdmin ? (
              <Button size="sm" disabled={Boolean(busy)} onClick={() => setEditing("new")}><Plus data-icon="inline-start" /> Add server</Button>
            ) : (
              <StatusBadge className="tabular-nums">{servers.length}</StatusBadge>
            )}
          </CardAction>
        </CardHeader>
        <div className="flex flex-col divide-y">
          <Item className="rounded-none px-4 py-3">
            <ItemMedia><IconTile icon={Server} tone="brand" /></ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>SDLC platform</ItemTitle>
              <ItemDescription className="truncate">Built in · tickets, fix runs, projects, accounts and notifications</ItemDescription>
            </ItemContent>
            <ItemActions><StatusBadge tone="success" icon={Check}>Always on</StatusBadge></ItemActions>
          </Item>
          {!loaded && (
            <div className="flex items-center justify-center gap-2 px-6 py-6 text-sm text-muted-foreground"><Spinner /> Loading servers…</div>
          )}
          {loaded && servers.length === 0 && (
            <div className="flex flex-col items-center gap-2 px-6 py-8 text-center">
              <IconTile icon={Plug} />
              <p className="max-w-sm text-sm text-muted-foreground">
                {isAdmin ? "No external servers yet. Add a Streamable HTTP MCP endpoint to let the agent use its tools in chat." : "Your Super admins haven't added any external MCP servers yet."}
              </p>
            </div>
          )}
          {servers.map((server) => (
            <Item key={server.id} className="rounded-none px-4 py-3">
              <ItemMedia><IconTile icon={Globe} tone={server.last_error ? "danger" : server.is_enabled ? "info" : "neutral"} /></ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="flex max-w-full flex-wrap items-center gap-2">
                  <span className="truncate font-mono">{server.name}</span>
                  {server.last_error && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span tabIndex={0}><StatusBadge tone="danger" icon={CircleAlert}>Error</StatusBadge></span>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-xs break-words">{server.last_error}</TooltipContent>
                    </Tooltip>
                  )}
                  {!server.is_enabled && <StatusBadge>Off</StatusBadge>}
                </ItemTitle>
                <ItemDescription className="truncate">
                  {server.host} · {server.tools.length ? toolCount(server.tools.length) : "not tested yet"}
                  {server.header_names.length > 0 && <> · <Lock className="inline size-3 align-[-1px]" aria-hidden="true" /> {server.header_names.join(", ")}</>}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                {isAdmin ? (
                  <>
                    {busy === `test-${server.id}` || busy === `toggle-${server.id}` ? <Spinner className="text-muted-foreground" /> : null}
                    <Switch
                      checked={server.is_enabled}
                      disabled={Boolean(busy)}
                      onCheckedChange={(checked) => void toggle(server, checked)}
                      aria-label={`Use ${server.name} in chat`}
                    />
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" disabled={Boolean(busy)} aria-label={`More actions for ${server.name}`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => void run(`test-${server.id}`, () => testServer(server))}>
                          <RefreshCw /> Test connection
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setEditing(server)}>
                          <Pencil /> Edit
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(server)}>
                          <Trash2 /> Remove
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                ) : (
                  <StatusBadge tone={server.is_enabled ? "success" : "neutral"}>{server.is_enabled ? "Enabled" : "Off"}</StatusBadge>
                )}
              </ItemActions>
            </Item>
          ))}
        </div>
        <CardFooter className="border-t py-3">
          <p className="flex items-start gap-1.5 text-xs text-pretty text-muted-foreground">
            <ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            Tools run on the remote server with the headers you provide (stored encrypted and never shown again). The agent treats their output as untrusted data and confirms with you before using them to change anything.
          </p>
        </CardFooter>
      </Card>

      <McpServerDialog
        server={editing}
        onClose={() => setEditing(null)}
        onSaved={async (saved) => {
          setEditing(null);
          await load();
          await run(`test-${saved.id}`, () => testServer(saved));
        }}
      />

      <AlertDialog open={removing !== null} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The agent will no longer be able to use its tools, and its stored headers are deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { if (removing) void remove(removing); }}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function McpServerDialog({ server, onClose, onSaved }: {
  server: McpServer | "new" | null;
  onClose: () => void;
  onSaved: (server: McpServer) => Promise<void>;
}) {
  const existing = server && server !== "new" ? server : null;
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  const [replaceHeaders, setReplaceHeaders] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!server) return;
    setName(existing?.name ?? "");
    setUrl(existing?.url ?? "");
    setHeaders(existing ? existing.header_names.map((item) => newHeaderRow(item)) : [newHeaderRow()]);
    setReplaceHeaders(!existing);
    setError("");
    setTouched(false);
    setBusy(false);
  }, [server]); // eslint-disable-line react-hooks/exhaustive-deps

  const hostChanged = (() => {
    if (!existing) return false;
    try { return new URL(url).origin !== new URL(existing.url).origin; } catch { return false; }
  })();
  const editingHeaders = replaceHeaders || (hostChanged && existing!.header_names.length > 0);
  const nameIssue = !MCP_SERVER_NAME.test(name) ? "2–40 lowercase letters, digits or hyphens, starting with a letter or digit." : "";
  const urlIssue = (() => {
    try {
      const parsed = new URL(url);
      return ["https:", "http:"].includes(parsed.protocol) ? "" : "Use an https:// URL.";
    } catch {
      return "Enter the server's full URL, e.g. https://mcp.example.com/mcp.";
    }
  })();
  const filled = headers.filter((row) => row.name.trim());
  const headerIssue = editingHeaders && headers.some((row) => Boolean(row.name.trim()) !== Boolean(row.value)) ? "Enter both a name and a value for every header, or remove it." : "";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (nameIssue || urlIssue || headerIssue) return;
    setBusy(true);
    setError("");
    const headerValues = Object.fromEntries(filled.map((row) => [row.name.trim(), row.value]));
    try {
      const saved = existing
        ? await mcpServersApi.update(existing.id, {
          ...(name !== existing.name ? { name } : {}),
          ...(url.trim() !== existing.url ? { url: url.trim() } : {}),
          ...(editingHeaders ? { headers: headerValues } : {}),
        })
        : await mcpServersApi.create({ name, url: url.trim(), headers: headerValues });
      toast.success(existing ? `${saved.name} updated.` : `${saved.name} added.`, { description: "Testing the connection…" });
      await onSaved(saved);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }

  const updateRow = (key: number, patch: Partial<HeaderRow>) => setHeaders((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  return (
    <Dialog open={server !== null} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>{existing ? `Edit ${existing.name}` : "Add an MCP server"}</DialogTitle>
            <DialogDescription>Connect a Streamable HTTP MCP endpoint. Its tools appear in chat as <span className="font-mono">{name || "name"}__tool</span>.</DialogDescription>
          </DialogHeader>
          {error && (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <FieldGroup className="gap-4">
            <Field data-invalid={(touched && Boolean(nameIssue)) || undefined}>
              <FieldLabel htmlFor="mcp-name">Name</FieldLabel>
              <Input id="mcp-name" autoFocus value={name} onChange={(event) => setName(event.target.value.toLowerCase())} placeholder="sentry" className="font-mono" aria-invalid={(touched && Boolean(nameIssue)) || undefined} />
              {touched && nameIssue ? <FieldError>{nameIssue}</FieldError> : <FieldDescription>Short and unique; used as the prefix of its tool names.</FieldDescription>}
            </Field>
            <Field data-invalid={(touched && Boolean(urlIssue)) || undefined}>
              <FieldLabel htmlFor="mcp-url">URL</FieldLabel>
              <Input id="mcp-url" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://mcp.example.com/mcp" aria-invalid={(touched && Boolean(urlIssue)) || undefined} />
              {touched && urlIssue ? <FieldError>{urlIssue}</FieldError> : <FieldDescription>Must use https and be reachable from the internet.</FieldDescription>}
            </Field>
            <Field data-invalid={(touched && Boolean(headerIssue)) || undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel>Headers</FieldLabel>
                {existing && !editingHeaders && (
                  <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => setReplaceHeaders(true)}>Replace headers</Button>
                )}
              </div>
              {editingHeaders ? (
                <div className="flex flex-col gap-2">
                  {headers.map((row) => (
                    <div key={row.key} className="flex items-center gap-2">
                      <Input aria-label="Header name" value={row.name} onChange={(event) => updateRow(row.key, { name: event.target.value })} placeholder="Authorization" className="w-2/5 font-mono text-xs" />
                      <Input aria-label={`Value for ${row.name || "header"}`} type="password" autoComplete="off" value={row.value} onChange={(event) => updateRow(row.key, { value: event.target.value })} placeholder="Bearer …" className="flex-1" />
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${row.name || "header"}`} onClick={() => setHeaders((rows) => rows.filter((item) => item.key !== row.key))}>
                        <X />
                      </Button>
                    </div>
                  ))}
                  <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setHeaders((rows) => [...rows, newHeaderRow()])}>
                    <Plus data-icon="inline-start" /> Add header
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {existing?.header_names.length ? <span className="font-mono">{existing.header_names.join(", ")}</span> : "None"} — values are hidden and kept unless you replace them.
                </p>
              )}
              {touched && headerIssue ? (
                <FieldError>{headerIssue}</FieldError>
              ) : (
                <FieldDescription className="flex items-center gap-1.5">
                  <Lock className="size-3" aria-hidden="true" />
                  {hostChanged && existing!.header_names.length ? "The host changed, so enter the headers again." : "Encrypted before they are stored and never shown again."}
                </FieldDescription>
              )}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner data-icon="inline-start" />}
              {busy ? "Saving…" : existing ? "Save changes" : "Add server"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
