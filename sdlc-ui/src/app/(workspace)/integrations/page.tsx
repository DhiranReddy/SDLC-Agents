"use client";

import { useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowUpRight,
  Bell,
  BellOff,
  Cable,
  Check,
  CircleAlert,
  Cloud,
  Lock,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Send,
  Ticket,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  type ChannelKind,
  type Connection,
  type ConnectionProvider,
  type NotificationChannel,
} from "@/lib/api";
import { providerName, relativeTime } from "@/lib/format";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { GitHubMark } from "../../components/brand-marks";
import { IconTile, Page, PageHeader, StatusBadge } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";

const accountProviders: Array<{ id: ConnectionProvider; detail: string; icon: LucideIcon | "github" }> = [
  { id: "github", detail: "Pick from your public and private repositories and push fix branches.", icon: "github" },
  { id: "azure_devops", detail: "Azure Repos for code and Azure Boards for work items.", icon: Cloud },
  { id: "atlassian", detail: "Read Jira issues and post progress back to the ticket.", icon: Ticket },
];

const channelTypes: Array<{ id: ChannelKind; name: string; icon: LucideIcon; target: string; placeholder: string }> = [
  { id: "slack", name: "Slack", icon: MessageSquare, target: "Incoming webhook URL", placeholder: "https://hooks.slack.com/services/…" },
  { id: "teams", name: "Microsoft Teams", icon: Users, target: "Workflows webhook URL", placeholder: "https://…webhook.office.com/…" },
  { id: "outlook", name: "Outlook", icon: Mail, target: "Email recipients", placeholder: "team@example.com, lead@example.com" },
  { id: "gmail", name: "Gmail", icon: Mail, target: "Email recipients", placeholder: "team@example.com" },
];

const ALL_PROJECTS = "__all__";

export default function IntegrationsPage() {
  const { projects, refresh } = useWorkspace();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [kind, setKind] = useState<ChannelKind>("slack");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<NotificationChannel | null>(null);

  async function load() {
    const [connectionResult, channelResult] = await Promise.all([api.connections(), api.channels()]);
    setConnections(connectionResult.items);
    setChannels(channelResult.items);
  }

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
  }, []);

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
      <PageHeader eyebrow="Your toolchain" title="Integrations" description="Connect where your code and tickets live, and choose where the agent posts updates." />
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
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

      <div className="grid items-start gap-6 lg:grid-cols-2">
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
                <p className="max-w-xs text-sm text-muted-foreground">No destinations yet. Add one to hear when a fix starts, needs your input, or is ready to test.</p>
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
                  </ItemActions>
                </Item>
              );
            })}
            <Item className="rounded-none px-4 py-3 opacity-70">
              <ItemMedia><IconTile icon={Send} /></ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>Telegram</ItemTitle>
                <ItemDescription>Telegram notifications are on the way.</ItemDescription>
              </ItemContent>
              <ItemActions><StatusBadge>Coming soon</StatusBadge></ItemActions>
            </Item>
          </div>
        </Card>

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
      </div>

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
