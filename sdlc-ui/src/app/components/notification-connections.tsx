"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, CircleAlert, ExternalLink, Mail, MessageSquare, Send, Users } from "lucide-react";
import { toast } from "sonner";
import {
  api, type ChannelKind, type NotificationChannel, type NotificationConnectionOptions, type NotificationConnectionStatus,
  type NotificationEvent, type TelegramPairing,
} from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { IconTile, StatusBadge } from "./ui";
import { useWorkspace } from "./workspace-shell";

const providers = [
  { kind: "slack", name: "Slack", icon: MessageSquare, detail: "Authorize a workspace and choose a channel, or paste a webhook URL." },
  { kind: "teams", name: "Microsoft Teams", icon: Users, detail: "Connect a Teams Workflow to post updates to your channel." },
  { kind: "telegram", name: "Telegram", icon: Send, detail: "Pair a private chat with the shared bot. No bot token to copy." },
  { kind: "outlook", name: "Outlook", icon: Mail, detail: "Send updates to email recipients using the configured mail service." },
  { kind: "gmail", name: "Gmail", icon: Mail, detail: "Send updates to email recipients using the configured mail service." },
  { kind: "resend", name: "Resend", icon: Mail, detail: "Send updates to email recipients through the configured Resend SMTP account." },
] as const;
const eventLabels: Record<NotificationEvent, string> = {
  fix_started: "Fix started", input_needed: "Input needed", fix_prepared: "Fix prepared", fix_ready: "Fix ready",
  fix_failed: "Fix failed", pr_raised: "PR opened", pr_merged: "PR merged", pr_closed: "PR closed",
  review_approved: "Review approved", review_changes_requested: "Changes requested",
};
const allEvents = Object.keys(eventLabels) as NotificationEvent[];
const allProjects = "__all__";
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
type StartedConnection = { id: string; authorize_url: string; expires_at: string; opened: boolean };
type Editor = { kind: ChannelKind; channel?: NotificationChannel; started?: StartedConnection; method?: "webhook" };

async function startInNewTab(kind: "slack" | "telegram", options: NotificationConnectionOptions): Promise<StartedConnection> {
  const tab = window.open("about:blank", "_blank");
  try {
    if (tab) tab.opener = null;
    const started = await api.startNotificationConnection(kind, options);
    const opened = Boolean(tab && !tab.closed);
    if (opened && tab) tab.location.replace(started.authorize_url);
    return { ...started, opened };
  } catch (reason) {
    tab?.close();
    throw reason;
  }
}

export function NotificationConnections() {
  const { user, projects } = useWorkspace();
  const isAdmin = user.permissions.manage_team;
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [status, setStatus] = useState<NotificationConnectionStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [removing, setRemoving] = useState<NotificationChannel | null>(null);
  const load = useCallback(async () => {
    const [destinations, availability] = await Promise.all([
      api.channels(), isAdmin ? api.notificationConnectionStatus() : Promise.resolve(null),
    ]);
    setChannels(destinations.items);
    setStatus(availability);
    setLoaded(true);
  }, [isAdmin]);
  useEffect(() => { void load().catch((reason: unknown) => setError(messageOf(reason))); }, [load]);
  useEffect(() => {
    if (editor?.kind !== "slack" || !editor.started) return;
    let active = true;
    const refresh = () => { void load().catch((reason: unknown) => { if (active) setError(messageOf(reason)); }); };
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [editor, load]);

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    setError("");
    try { await work(); } catch (reason) { setError(messageOf(reason)); } finally { setBusy(""); }
  }

  return (
    <section className="space-y-4" aria-labelledby="notification-connections-title">
      <div>
        <h2 id="notification-connections-title" className="flex items-center gap-2 text-base font-semibold"><Bell className="size-4" /> Notification connections</h2>
        <p className="mt-1 text-sm text-muted-foreground">Choose where run updates go. These connections send notifications only, not agent commands.</p>
        {isAdmin && <p className="mt-1 text-xs text-muted-foreground">Quick connections use all projects and run events. You can change these preferences with Manage after connecting.</p>}
      </div>
      {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}<Button variant="link" size="sm" onClick={() => void run("reload", load)}>Retry</Button></AlertDescription></Alert>}
      {!loaded && !error && <p className="text-sm text-muted-foreground">Loading notification connections...</p>}
      <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
        {providers.map((provider) => {
          const destinations = channels.filter((channel) => channel.kind === provider.kind);
          return (
            <Card key={provider.kind} className="min-w-0">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <IconTile icon={provider.icon} tone="brand" />
                  <StatusBadge>{destinations.length ? `${destinations.length} destination${destinations.length === 1 ? "" : "s"}` : "Not connected"}</StatusBadge>
                </div>
                <CardTitle>{provider.name}</CardTitle>
                <CardDescription>{provider.detail}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {isAdmin && provider.kind === "slack" && status?.slack.reason && <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground"><strong className="font-medium text-foreground">OAuth setup needed. </strong>{status.slack.reason}</p>}
                {isAdmin && provider.kind === "telegram" && status?.telegram.reason && <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground"><strong className="font-medium text-foreground">Bot setup needed. </strong>{status.telegram.reason}</p>}
                {isAdmin && provider.kind === "teams" && !destinations.length && <p className="text-xs text-muted-foreground">Requires a Teams Workflows HTTP POST URL. The connection guide opens below; no Microsoft OAuth app is needed.</p>}
                {destinations.map((channel) => (
                  <div key={channel.id} className="space-y-2 border-t pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 break-words text-sm font-medium">{channel.name}</p>
                      <StatusBadge tone={!channel.is_enabled ? "neutral" : channel.last_error ? "warning" : "success"}>
                        {!channel.is_enabled ? "Paused" : channel.last_error ? "Needs attention" : "Connected"}
                      </StatusBadge>
                    </div>
                    {channel.destination && <p className="break-words text-xs text-muted-foreground">{channel.destination}</p>}
                    <p className="text-xs text-muted-foreground">
                      {channel.project_id ? projects.find((project) => project.id === channel.project_id)?.name ?? "One project" : "All projects"}
                      {" / "}{channel.events.length} event{channel.events.length === 1 ? "" : "s"}
                    </p>
                    <p className="text-xs text-muted-foreground">{channel.last_tested_at ? `Test sent ${relativeTime(channel.last_tested_at)}` : "Not tested yet"}</p>
                    {channel.last_error && <p role="status" className="text-xs text-destructive">{channel.last_error}</p>}
                    {isAdmin && (
                      <div className="flex flex-wrap gap-1">
                        <Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void run(channel.id, async () => {
                          try { await api.testChannel(channel.id); toast.success(`Test sent to ${channel.name}.`); } finally { await load(); }
                        })}>{busy === channel.id ? <Spinner /> : <Send />} Send test</Button>
                        <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => setEditor({ kind: channel.kind, channel })}>Manage</Button>
                        <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => setRemoving(channel)}>Disconnect</Button>
                      </div>
                    )}
                  </div>
                ))}
                {isAdmin ? (
                  <Button variant="outline" className="w-full" disabled={!loaded || Boolean(busy)} onClick={() => {
                    if ((provider.kind === "slack" || provider.kind === "telegram") && status?.[provider.kind].available) {
                      const kind = provider.kind;
                      void run(`connect-${kind}`, async () => {
                        const started = await startInNewTab(kind, { name: provider.name, project_id: null, events: allEvents });
                        setEditor({ kind, started });
                      });
                    } else setEditor({ kind: provider.kind });
                  }}>
                    {busy === `connect-${provider.kind}` && <Spinner />}
                    {destinations.length ? "Add destination" : provider.kind === "gmail" || provider.kind === "outlook" || provider.kind === "resend" ? "Add recipients" : `Connect ${provider.name}`}
                  </Button>
                ) : <p className="text-xs text-muted-foreground">Managed by your team&apos;s Super admins.</p>}
                {isAdmin && provider.kind === "slack" && status?.slack.available && <Button variant="link" size="sm" className="h-auto w-full whitespace-normal" disabled={Boolean(busy)} onClick={() => setEditor({ kind: "slack", method: "webhook" })}>Use a Slack webhook instead</Button>}
              </CardContent>
            </Card>
          );
        })}
      </div>
      {editor && (
        <ConnectionEditor key={`${editor.kind}:${editor.channel?.id ?? "new"}`} editor={editor} status={status}
          onClose={() => setEditor(null)} onSaved={async () => { setEditor(null); await run("reload", load); }} />
      )}
      <AlertDialog open={Boolean(removing)} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Disconnect {removing?.name}?</AlertDialogTitle><AlertDialogDescription>
            The agent will stop posting updates to this destination. This does not uninstall the Slack app, remove the Teams Workflow, or block the Telegram bot.
          </AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => {
            if (removing) void run("disconnect", async () => { await api.deleteChannel(removing.id); toast.success("Destination disconnected."); await load(); });
          }}>Disconnect</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function ConnectionEditor({ editor, status, onClose, onSaved }: {
  editor: Editor; status: NotificationConnectionStatus | null; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const { projects } = useWorkspace();
  const { kind, channel } = editor;
  const provider = providers.find((item) => item.kind === kind)!;
  const [name, setName] = useState(channel?.name ?? "");
  const [target, setTarget] = useState("");
  const [projectId, setProjectId] = useState(channel?.project_id ?? null);
  const [events, setEvents] = useState<string[]>(channel?.events ?? allEvents);
  const [enabled, setEnabled] = useState(channel?.is_enabled ?? true);
  const [slackMethod, setSlackMethod] = useState(editor.method ?? (status?.slack.available ? "oauth" : "webhook"));
  const [pairing, setPairing] = useState<(TelegramPairing & StartedConnection) | null>(
    kind === "telegram" && editor.started ? { ...editor.started, state: "waiting", destination: null } : null,
  );
  const [authorization, setAuthorization] = useState<StartedConnection | null>(kind === "slack" ? editor.started ?? null : null);
  const [pollFailed, setPollFailed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!pairing || pairing.state === "ready" || pollFailed) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await api.telegramPairing(pairing.id);
        if (cancelled) return;
        if (result.state === "ready") setPairing((current) => current && ({ ...current, ...result }));
        else timer = setTimeout(() => { void poll(); }, 2000);
      } catch (reason) {
        if (!cancelled) { setError(messageOf(reason)); setPollFailed(true); }
      }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pairing, pollFailed]);

  async function close() {
    if (busy) return;
    setBusy(true);
    if (pairing) {
      try { await api.cancelTelegramPairing(pairing.id); } catch (reason) { toast.error(`Could not cancel pairing: ${messageOf(reason)}. The link expires in 10 minutes.`); }
    }
    onClose();
  }

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const options = { name: name.trim() || provider.name, project_id: projectId, events };
      if (channel) {
        await api.updateChannel(channel.id, { ...options, is_enabled: enabled });
      } else if (kind === "telegram") {
        if (!pairing) {
          const started = await startInNewTab("telegram", options);
          setPairing({ ...started, state: "waiting", destination: null });
          return;
        }
        await api.confirmTelegramPairing(pairing.id);
      } else if (kind === "slack" && slackMethod === "oauth") {
        if (authorization) { await onSaved(); return; }
        setAuthorization(await startInNewTab("slack", options));
        return;
      } else {
        await api.createChannel({ ...options, kind, target: target.trim() });
      }
      toast.success(channel ? "Destination preferences saved." : "Destination connected. Send a test to verify delivery.");
      await onSaved();
    } catch (reason) { setError(messageOf(reason)); } finally { setBusy(false); }
  }

  const manual = !channel && kind !== "telegram" && (kind !== "slack" || slackMethod === "webhook");
  const unavailable = !channel && kind === "telegram" && !status?.telegram.available;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{channel ? `Manage ${channel.name}` : `Connect ${provider.name}`}</DialogTitle>
          <DialogDescription>{channel ? "Change preferences without exposing stored credentials. To change the destination, disconnect it and connect again." : provider.detail}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="space-y-5">
          {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
          {!channel && kind === "slack" && !authorization && (
            <Field>
              <FieldLabel htmlFor="notification-slack-method">Connection method</FieldLabel>
              <Select value={slackMethod} onValueChange={setSlackMethod}>
                <SelectTrigger id="notification-slack-method" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="oauth" disabled={!status?.slack.available}>Authorize with Slack</SelectItem><SelectItem value="webhook">Paste a webhook URL</SelectItem></SelectContent>
              </Select>
              {status?.slack.reason && <FieldDescription>{status.slack.reason}</FieldDescription>}
            </Field>
          )}
          {!channel && kind === "teams" && (
            <div className="space-y-2 rounded-lg border p-3 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">1. Create a Workflow in Teams</p>
              <Button asChild variant="outline"><a href="https://teams.microsoft.com" target="_blank" rel="noopener noreferrer">Open Microsoft Teams <ExternalLink /></a></Button>
              <ol className="list-decimal space-y-1 pl-4">
                <li>Next to your channel, select &quot;...&quot; then Workflows. Use a webhook template or &quot;When a Teams webhook request is received&quot;.</li>
                <li>Choose &quot;Anyone&quot; for the trigger, then choose your team and channel and save the workflow.</li>
                <li>Copy its HTTP POST URL below. Keep the URL private and add a co-owner to avoid orphaned workflows.</li>
              </ol>
              <a className="inline-flex items-center gap-1 text-primary underline" href="https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook" target="_blank" rel="noopener noreferrer">Teams setup guide <ExternalLink className="size-3" /></a>
              <p>Use Workflows, not the retired Office 365 connectors.</p>
              <p className="font-medium text-foreground">2. Return here and paste the URL</p>
              <p>Opening Teams does not connect it yet. Save the Workflow, copy its HTTP POST URL, then paste it below.</p>
            </div>
          )}
          {manual && kind === "slack" && <div className="space-y-2 rounded-lg border p-3 text-sm text-muted-foreground">
            <p>{status?.slack.available ? "Use an existing incoming-webhook URL instead of authorizing again." : "Prefer authorization? Ask your host administrator to enable the Slack app once. No webhook URL is needed after that."}</p>
            <p>For manual setup, open your Slack app, enable Incoming Webhooks and choose Add New Webhook to Workspace. Select a channel, copy the URL, then return here.</p>
            <Button asChild variant="outline"><a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer">Open Slack app setup <ExternalLink /></a></Button>
          </div>}
          {unavailable && <Alert><CircleAlert /><AlertDescription>{status?.telegram.reason ?? "Telegram pairing is not configured."}</AlertDescription></Alert>}
          {authorization ? (
            <div className="space-y-3 rounded-lg border p-4">
              <p className="font-medium">Finish connecting in Slack</p>
              <p className="text-sm text-muted-foreground">{authorization.opened ? "Slack authorization opened in a new tab." : "Your browser did not open a tab. Use the link below to continue."} Choose your workspace and channel there. No webhook URL needs to be copied.</p>
              <Button asChild variant="outline"><a href={authorization.authorize_url} target="_blank" rel="noopener noreferrer">Open Slack authorization <ExternalLink /></a></Button>
              <p className="text-sm text-muted-foreground">After Slack returns to Integrations, use that tab or come back and refresh connections below. Cancelled or failed authorization does not add a connection.</p>
            </div>
          ) : pairing ? (
            <div className="space-y-3 rounded-lg border p-4">
              {pairing.state === "ready" ? (
                <><p className="font-medium">Confirm {pairing.destination}</p><p className="text-sm text-muted-foreground">Check this is your intended private chat. Only then confirm below to enable notifications.</p></>
              ) : (
                <><p className="text-sm text-muted-foreground">{pairing.opened ? "Telegram opened in a new tab. Press Start in your private chat with the bot." : "Your browser did not open a tab. Use the link below, then press Start."}</p>
                  <Button asChild variant="outline"><a href={pairing.authorize_url} target="_blank" rel="noopener noreferrer">Open Telegram and press Start <ExternalLink /></a></Button>
                  <p className="text-sm text-muted-foreground">Then return here. Waiting for the bot to receive Start. This link expires in 10 minutes.</p></>
              )}
              {pollFailed && <Button type="button" variant="outline" onClick={() => { setError(""); setPollFailed(false); }}>Retry pairing check</Button>}
            </div>
          ) : (
            <FieldGroup>
              {channel && <Field><FieldLabel htmlFor="notification-name">Display label (optional)</FieldLabel><Input id="notification-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={provider.name} maxLength={200} disabled={busy} /><FieldDescription>Only a label in SDLC Agent. It does not change the workspace, channel or chat in {provider.name}.</FieldDescription></Field>}
              {manual && (
                <Field>
                  <FieldLabel htmlFor="notification-target">{kind === "slack" || kind === "teams" ? "Webhook URL" : "Email recipients"}</FieldLabel>
                  <Input id="notification-target" type={kind === "slack" || kind === "teams" ? "password" : "text"} autoComplete="off" value={target} onChange={(event) => setTarget(event.target.value)} required maxLength={2000}
                    placeholder={kind === "slack" || kind === "teams" ? "https://..." : "team@example.com, lead@example.com"} disabled={busy} />
                  <FieldDescription>Stored encrypted. Existing credentials are never displayed.</FieldDescription>
                </Field>
              )}
              <details open={Boolean(channel)} className="space-y-4 rounded-lg border p-3">
                <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Notification preferences (optional)</summary>
                <p className="text-xs text-muted-foreground">Defaults to all projects and events. Change these if you only want specific updates.</p>
              <Field>
                <FieldLabel htmlFor="notification-project">Applies to</FieldLabel>
                <Select value={projectId ?? allProjects} onValueChange={(value) => setProjectId(value === allProjects ? null : value)} disabled={busy}>
                  <SelectTrigger id="notification-project" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value={allProjects}>All projects</SelectItem>{projects.map((project) => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <fieldset disabled={busy} className="space-y-2">
                <legend className="mb-2 text-sm font-medium">Notify me about</legend>
                <div className="grid grid-cols-2 gap-3">
                  {allEvents.map((event) => <label key={event} className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1 accent-primary" checked={events.includes(event)} onChange={(change) => setEvents((current) => change.target.checked ? [...current, event] : current.filter((value) => value !== event))} />
                    {eventLabels[event]}
                  </label>)}
                </div>
                {!events.length && <p className="text-xs text-destructive">Select at least one event.</p>}
              </fieldset>
              </details>
              {channel && <Field orientation="horizontal"><FieldLabel htmlFor="notification-enabled">Notifications enabled</FieldLabel><Switch id="notification-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={busy} /></Field>}
            </FieldGroup>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => void close()} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy || unavailable || !events.length || (manual && !target.trim()) || Boolean(pairing && pairing.state !== "ready")}>
              {busy && <Spinner />}{channel ? "Save preferences" : authorization ? "Refresh connections" : kind === "telegram" ? pairing ? "Confirm connection" : "Open Telegram" : kind === "slack" && slackMethod === "oauth" ? "Continue with Slack" : "Save destination"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
