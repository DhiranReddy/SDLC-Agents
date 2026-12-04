"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Copy,
  Ellipsis,
  FolderKanban,
  MessageSquare,
  Pin,
  PinOff,
  Search,
  ShieldCheck,
  SquarePen,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { api, type ChatMessage, type ChatOptions, type ChatProgress, type ChatSession, type ChatToolEvent } from "@/lib/api";
import { shortAge } from "@/lib/format";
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
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { attachmentProblem, MAX_ATTACHMENTS, SentAttachments, type PendingAttachment } from "../../components/chat/attachments";
import { Composer, ComposerHint, type ComposerMenu } from "../../components/chat/composer";
import { LiveCodeChanges } from "../../components/live-code-changes";
import { Markdown } from "../../components/chat/markdown";
import { PlanCard } from "../../components/chat/plan-card";
import { PullRequestCard } from "../../components/chat/pull-request-card";
import { PushRunCard } from "../../components/chat/push-run-card";
import { parseInput, SLASH_COMMANDS, type SlashAction } from "../../components/chat/slash-commands";
import { stepsFromCalls, ToolSteps, type ToolStep } from "../../components/chat/tool-steps";
import { Eyebrow, LogoMark } from "../../components/ui";
import { useWorkspace } from "../../components/workspace-shell";

const MODEL_KEY = "sdlc.chat.model";
const TOOLS_KEY = "sdlc.chat.tools";
const MCP_SERVERS_KEY = "sdlc.chat.mcp-servers";
const starterCommands: Record<string, string> = {
  fix: "Start a fix",
  plan: "Plan a change",
  ready: "Ready to test",
  runs: "Recent runs",
  onboard: "Connect a repository",
};

function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

const sessionTitle = (session: ChatSession) => (session.title === "New chat" ? "New conversation" : session.title);
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
const ATTACHMENTS_ONLY_PROMPT = "Please take a look at the attached files.";

/** The reply being written: text so far and tool steps, until the stored reply replaces it. */
interface LiveReply {
  sessionId: string;
  /** Id of the stored user message; null until the server confirms it. */
  userId: number | null;
  text: string;
  steps: ToolStep[];
  stopped: boolean;
}

function upsertStep(steps: ToolStep[], event: ChatToolEvent): ToolStep[] {
  const step: ToolStep = { id: event.id, label: event.label, summary: event.summary, status: event.status };
  return steps.some((item) => item.id === event.id) ? steps.map((item) => (item.id === event.id ? step : item)) : [...steps, step];
}

export default function ChatPage() {
  const { user, projects, refresh } = useWorkspace();
  const router = useRouter();
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState("");
  const [search, setSearch] = useState("");
  const [session, setSession] = useState<ChatSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [events, setEvents] = useState<ChatProgress[]>([]);
  const [fileEdits, setFileEdits] = useState<ChatProgress[]>([]);
  const [loadingSession, setLoadingSession] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [options, setOptions] = useState<ChatOptions | null>(null);
  const [model, setModel] = useState("");
  const [toolGroups, setToolGroups] = useState<string[]>([]);
  const [mcpServers, setMcpServers] = useState<string[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<ComposerMenu>(null);
  const [pendingDelete, setPendingDelete] = useState<ChatSession | null>(null);
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [live, setLive] = useState<LiveReply | null>(null);
  // Screen-reader summary of the streamed reply; the streaming text itself is not announced token by token.
  const [announcement, setAnnouncement] = useState("");
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastEventId = useRef(0);
  const projectDirty = useRef(false);
  const sessionRef = useRef<ChatSession | null>(null);
  const replyAbort = useRef<AbortController | null>(null);
  const sessionsRequest = useRef(0);
  const sessionRequest = useRef(0);
  const searchRef = useRef(search);
  searchRef.current = search;
  sessionRef.current = session;
  const attachmentsRef = useRef<PendingAttachment[]>([]);
  attachmentsRef.current = attachments;

  /** Leaving a conversation stops its reply in progress and drops files that were not sent. */
  const resetTurnState = useCallback(() => {
    replyAbort.current?.abort();
    replyAbort.current = null;
    setLive(null);
    setSending(false);
    for (const item of attachmentsRef.current) {
      if (item.preview) URL.revokeObjectURL(item.preview);
      if (item.id) void api.deleteChatAttachment(item.id).catch(() => undefined);
    }
    setAttachments([]);
  }, []);

  // Models and tools offered by the server, with the user's last choices restored.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get("connected");
    const connectionError = params.get("connection_error");
    if (connected === "github") window.setTimeout(() => toast.success("GitHub connected. Loading your Copilot models."), 0);
    if (connectionError) window.setTimeout(() => toast.error(connectionError), 0);
    if (connected || connectionError) window.history.replaceState(null, "", window.location.pathname);
    void api.chatOptions().then((result) => {
      setOptions(result);
      const savedModel = window.localStorage.getItem(MODEL_KEY);
      setModel(result.models.some((item) => item.id === savedModel) ? savedModel! : result.models.find((item) => item.is_default)?.id ?? result.models[0]?.id ?? "");
      const allGroups = result.mcp_servers.filter((server) => !server.external).flatMap((server) => server.tool_groups.map((group) => group.id));
      let saved: string[] | null;
      try { saved = JSON.parse(window.localStorage.getItem(TOOLS_KEY) ?? "null") as string[] | null; } catch { saved = null; }
      setToolGroups(Array.isArray(saved) ? saved.filter((id) => allGroups.includes(id)) : allGroups);
      const external = result.mcp_servers.filter((server) => server.external).map((server) => server.id);
      let savedServers: string[] | null;
      try { savedServers = JSON.parse(window.localStorage.getItem(MCP_SERVERS_KEY) ?? "null") as string[] | null; } catch { savedServers = null; }
      setMcpServers(Array.isArray(savedServers) ? savedServers.filter((id) => external.includes(id)) : external);
    }).catch((reason: unknown) => setError(errorText(reason)));
  }, []);

  const loadSessions = useCallback(async (query = "") => {
    const request = ++sessionsRequest.current;
    setSessionsLoading(true);
    setSessionsError("");
    try {
      const result = await api.chatSessions(query);
      if (request === sessionsRequest.current) setSessions(result.items);
    } catch (reason) {
      if (request === sessionsRequest.current) setSessionsError(errorText(reason));
    } finally {
      if (request === sessionsRequest.current) setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadSessions(search), search ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      sessionsRequest.current += 1;
    };
  }, [search, loadSessions]);

  const openSession = useCallback(async (next: ChatSession) => {
    const request = ++sessionRequest.current;
    if (sessionRef.current?.id !== next.id) resetTurnState();
    sessionRef.current = next;
    setSession(next);
    setProjectId(next.project_id);
    projectDirty.current = false;
    setMessages([]);
    setEvents([]);
    setFileEdits([]);
    setError("");
    lastEventId.current = 0;
    setLoadingSession(true);
    window.history.replaceState(null, "", `/chat?c=${next.id}`);
    try {
      const result = await api.chatMessages(next.id);
      if (request === sessionRequest.current) setMessages((current) => mergeMessages(current, result.items));
    } catch (reason) {
      if (request === sessionRequest.current) setError(errorText(reason));
    } finally {
      if (request === sessionRequest.current) setLoadingSession(false);
    }
  }, [resetTurnState]);

  // Opens a conversation linked from elsewhere (e.g. a run's "Open conversation").
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("c");
    if (!requested) return;
    void api.chatSessions().then(({ items }) => {
      const match = items.find((item) => item.id === requested);
      if (match) void openSession(match);
    }).catch(() => undefined);
  }, [openSession]);

  const newChat = useCallback(() => {
    sessionRequest.current++;
    sessionRef.current = null;
    setLoadingSession(false);
    resetTurnState();
    setSession(null);
    setMessages([]);
    setEvents([]);
    setFileEdits([]);
    setError("");
    setDraft("");
    projectDirty.current = projectId !== null;
    window.history.replaceState(null, "", "/chat");
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [projectId, resetTurnState]);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    const lastMessage = messages.reduce((max, message) => Math.max(max, message.id), 0);
    void api.streamChat(session.id, lastMessage, lastEventId.current, {
      onMessage: (message) => setMessages((current) => mergeMessages(current, [message])),
      onProgress: (event) => {
        if (controller.signal.aborted) return;
        lastEventId.current = Math.max(lastEventId.current, event.id);
        setEvents((current) => current.some((item) => item.id === event.id) ? current : [...current, event].slice(-30));
        if (event.step === "file_change") {
          setFileEdits((current) => [
            ...current.filter((item) => !(item.run_id === event.run_id && typeof item.data === "object" && item.data !== null
              && typeof event.data === "object" && event.data !== null && "path" in item.data && "path" in event.data && item.data.path === event.data.path)),
            event,
          ].slice(-20));
        }
      },
    }, controller.signal).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(errorText(reason));
    });
    return () => controller.abort();
  }, [session, messages.length]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, events, sending, live]);

  function runAction(action: SlashAction) {
    if (action === "new") newChat();
    else setOpenMenu(action);
  }

  async function ensureSession(): Promise<ChatSession> {
    if (sessionRef.current) return sessionRef.current;
    const created = await api.createChatSession();
    sessionRef.current = created.session;
    setSession(created.session);
    setSessions((current) => [created.session, ...current]);
    setMessages(created.messages);
    window.history.replaceState(null, "", `/chat?c=${created.session.id}`);
    projectDirty.current = projectId !== null;
    return created.session;
  }

  async function addFiles(files: File[]) {
    if (sessionRef.current?.is_read_only) return;
    const accepted: File[] = [];
    for (const file of files) {
      const problem = attachmentProblem(file);
      if (problem) toast.error(problem);
      else accepted.push(file);
    }
    const room = MAX_ATTACHMENTS - attachmentsRef.current.length;
    if (accepted.length > room) toast.error(`You can attach up to ${MAX_ATTACHMENTS} files per message`);
    const batch = accepted.slice(0, Math.max(room, 0)).map((file): PendingAttachment => ({
      key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      status: "uploading",
    }));
    if (!batch.length) return;
    setAttachments((current) => [...current, ...batch]);
    const update = (key: string, patch: Partial<PendingAttachment>) =>
      setAttachments((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
    let target: ChatSession;
    try {
      target = await ensureSession();
    } catch (reason) {
      for (const item of batch) update(item.key, { status: "error", error: errorText(reason) });
      return;
    }
    await Promise.all(batch.map(async (item) => {
      try {
        const uploaded = await api.uploadChatAttachment(target.id, item.file);
        if (!attachmentsRef.current.some((current) => current.key === item.key)) {
          void api.deleteChatAttachment(uploaded.id).catch(() => undefined);
          return;
        }
        update(item.key, { status: "ready", id: uploaded.id });
      } catch (reason) {
        update(item.key, { status: "error", error: errorText(reason) });
      }
    }));
  }

  function removeAttachment(key: string) {
    if (sessionRef.current?.is_read_only) return;
    const item = attachmentsRef.current.find((current) => current.key === key);
    if (!item) return;
    if (item.preview) URL.revokeObjectURL(item.preview);
    if (item.id) void api.deleteChatAttachment(item.id).catch(() => undefined);
    setAttachments((current) => current.filter((current_) => current_.key !== key));
  }

  function stopReply() {
    replyAbort.current?.abort();
    replyAbort.current = null;
    setLive((current) => current && { ...current, stopped: true, steps: current.steps.map((step) => step.status === "running" ? { ...step, status: "error", summary: "Stopped" } : step) });
    setSending(false);
  }

  async function submit(raw: string, { verbatim = false }: { verbatim?: boolean } = {}) {
    if (sessionRef.current?.is_read_only) return;
    const ready = attachmentsRef.current.filter((item) => item.status === "ready" && item.id);
    if (sending || (!raw.trim() && !ready.length)) return;
    if (attachmentsRef.current.some((item) => item.status === "uploading")) return;
    let text = raw.trim();
    if (!verbatim && text) {
      const parsed = parseInput(raw);
      if (parsed.kind === "error") {
        toast.error(parsed.message);
        return;
      }
      if (parsed.kind === "action") {
        setDraft("");
        runAction(parsed.command.action!);
        return;
      }
      text = parsed.text;
    }
    const content = text || ATTACHMENTS_ONLY_PROMPT;
    const sent = verbatim ? [] : ready;
    if (!verbatim) {
      setDraft("");
      setAttachments((current) => current.filter((item) => !sent.includes(item)));
    }
    setSending(true);
    setError("");
    const optimistic: ChatMessage = {
      id: -Date.now(),
      role: "user",
      content,
      run_id: null,
      created_at: new Date().toISOString(),
      attachments: sent.map((item) => ({ id: item.id!, file_name: item.file.name || "Pasted image", mime_type: item.file.type, size_bytes: item.file.size })),
    };
    const controller = new AbortController();
    replyAbort.current = controller;
    let stored = false;
    let target: ChatSession;
    const restore = () => {
      if (verbatim) return;
      setDraft((current) => current || raw);
      if (!stored) setAttachments((current) => [...sent.filter((item) => !current.includes(item)), ...current]);
    };
    try {
      target = await ensureSession();
      const sessionId = target.id;
      const active = () => sessionRef.current?.id === sessionId && !controller.signal.aborted;
      setMessages((current) => [...current, optimistic]);
      setLive({ sessionId, userId: null, text: "", steps: [], stopped: false });
      setAnnouncement("The agent is working on a reply…");
      await api.streamChatMessage(sessionId, content, {
        model: model || undefined,
        tool_groups: options ? toolGroups : undefined,
        mcp_servers: options ? mcpServers : undefined,
        ...(projectDirty.current ? { project_id: projectId } : {}),
        ...(sent.length ? { attachment_ids: sent.map((item) => item.id!) } : {}),
      }, {
        onUser: (message) => {
          stored = true;
          projectDirty.current = false;
          for (const item of sent) if (item.preview) URL.revokeObjectURL(item.preview);
          if (!active()) return;
          setMessages((current) => mergeMessages(current.filter((item) => item.id !== optimistic.id), [message]));
          setLive((current) => current && { ...current, userId: message.id });
        },
        onDelta: (delta) => {
          if (active()) setLive((current) => current && { ...current, text: current.text + delta });
        },
        onTool: (event) => {
          if (active()) setLive((current) => current && { ...current, steps: upsertStep(current.steps, event) });
        },
        onPlan: (message) => {
          if (!active()) return;
          setMessages((current) => mergeMessages(current, [message]));
          setAnnouncement("The agent proposed a plan for your review.");
        },
        onDone: (message) => {
          if (!active()) return;
          setMessages((current) => mergeMessages(current, [message]));
          setLive(null);
          setAnnouncement(`The agent replied: ${plainText(message.content)}`);
          if (message.data?.tool_calls?.some((call) => ["start_fix", "retry_fix", "raise_pull_request", "cancel_fix"].includes(call.name) && call.ok)) {
            void refresh().catch(() => undefined);
          }
        },
        onError: (message, reply) => {
          if (!active()) return;
          setLive(null);
          setAnnouncement(`The agent could not finish: ${message}`);
          if (reply) setMessages((current) => mergeMessages(current, [reply]));
          else setError(message);
          restore();
        },
      }, controller.signal);
      setSessions((current) => current.map((item) => item.id === sessionId
        ? { ...item, title: item.title === "New chat" ? content.slice(0, 60) : item.title, project_id: projectId, updated_at: new Date().toISOString() }
        : item).sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
    } catch (reason) {
      if (controller.signal.aborted) {
        // The server keeps the message (it arrives on the live stream) and stores the partial reply as stopped.
        if (!stored) {
          setMessages((current) => current.filter((message) => message.id !== optimistic.id));
          setLive(null);
        }
        return;
      }
      setMessages((current) => current.filter((message) => message.id !== optimistic.id));
      setLive(null);
      setError(errorText(reason));
      restore();
    } finally {
      if (replyAbort.current === controller) {
        replyAbort.current = null;
        setSending(false);
      }
    }
  }

  async function decidePlan(message: ChatMessage, decision: "approve" | "reject", note?: string) {
    if (!session || session.is_read_only) return;
    try {
      const updated = await api.decidePlan(session.id, message.id, decision, note);
      setMessages((current) => mergeMessages(current, [updated]));
      toast.success(decision === "approve" ? "Plan approved" : "Feedback sent to the agent");
      const workItem = updated.data?.user_request?.title ?? updated.data?.ticket_id ?? "the request";
      const project = updated.data?.project_name ? ` on ${updated.data.project_name}` : "";
      await submit(decision === "approve" ? `Approved — start work on ${workItem}${project} following the plan.` : `Rejected: ${note ?? ""}`.trim(), { verbatim: true });
    } catch (reason) {
      toast.error(errorText(reason));
    }
  }

  async function deleteSession(target: ChatSession) {
    if (target.is_read_only) return;
    try {
      await api.deleteChatSession(target.id);
      setSessions((current) => current.filter((item) => item.id !== target.id));
      if (session?.id === target.id) newChat();
      toast.success("Conversation deleted");
    } catch (reason) {
      toast.error(errorText(reason));
    }
  }

  async function togglePin(target: ChatSession) {
    if (target.is_read_only) return;
    setPinningId(target.id);
    try {
      const updated = await api.pinChatSession(target.id, !target.is_pinned);
      setSessions((current) => current.map((item) => item.id === target.id ? { ...item, is_pinned: updated.is_pinned } : item)
        .sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned) || b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id)));
      setSession((current) => current?.id === target.id ? { ...current, is_pinned: updated.is_pinned } : current);
      await loadSessions(searchRef.current);
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setPinningId(null);
    }
  }

  const modelLabels = useMemo(() => new Map(options?.models.map((item) => [item.id, item.label]) ?? []), [options]);
  const reloadChatOptions = useCallback(async () => {
    const result = await api.chatOptions();
    setOptions(result);
    if (!result.models.some((item) => item.id === model)) {
      const fallback = result.models.find((item) => item.is_default)?.id ?? result.models[0]?.id ?? "";
      setModel(fallback);
      window.localStorage.setItem(MODEL_KEY, fallback);
    }
    return result;
  }, [model]);
  // A stopped reply stays on screen until its stored version arrives on the live stream.
  const liveReply = live && live.sessionId === session?.id
    && !(live.userId !== null && messages.some((message) => message.role === "assistant" && message.kind !== "plan" && message.id > live.userId!))
    ? live : null;
  const conversation = Boolean(session) || messages.length > 0 || events.length > 0 || sending || loadingSession;
  const lastUserMessage = [...messages].reverse().find((message) => message.role === "user")?.content;
  const firstName = (user.name ?? user.email).split(/[\s@]/)[0];

  const composer = (variant: "hero" | "docked") => (
    <Composer
      ref={inputRef}
      variant={variant}
      value={draft}
      onChange={setDraft}
      onSubmit={(raw) => void submit(raw)}
      onAction={runAction}
      sending={sending}
      streaming={sending && liveReply !== null}
      onStop={stopReply}
      attachments={attachments}
      onAddFiles={(files) => void addFiles(files)}
      onRemoveAttachment={removeAttachment}
      options={options}
      model={model}
      onModelChange={(id) => { setModel(id); window.localStorage.setItem(MODEL_KEY, id); }}
      onConnectClaude={async (apiKey) => {
        const result = await api.connectAnthropicModel(apiKey);
        await reloadChatOptions();
        toast.success(`Claude connected · ${result.model_count} models available.`);
      }}
      onDisconnectClaude={async () => {
        await api.disconnectAnthropicModel();
        await reloadChatOptions();
        toast.success("Claude disconnected.");
      }}
      onConnectGitHubCopilot={async () => {
        const { authorize_url } = await api.authorizeConnection("github", "/chat");
        window.location.assign(authorize_url);
      }}
      onRefreshModels={async () => {
        const result = await reloadChatOptions();
        toast.success(`${result.model_connections.github_copilot.model_count} GitHub Copilot models available.`);
      }}
      toolGroups={toolGroups}
      onToolGroupsChange={(ids) => { setToolGroups(ids); window.localStorage.setItem(TOOLS_KEY, JSON.stringify(ids)); }}
      mcpServers={mcpServers}
      onMcpServersChange={(ids) => { setMcpServers(ids); window.localStorage.setItem(MCP_SERVERS_KEY, JSON.stringify(ids)); }}
      projects={projects}
      projectId={projectId}
      onProjectChange={(id) => { setProjectId(id); projectDirty.current = true; }}
      onOnboardProjects={user.permissions.onboard_projects ? () => router.push("/onboarding?step=1") : undefined}
      openMenu={openMenu}
      onOpenMenuChange={setOpenMenu}
      lastUserMessage={lastUserMessage}
    />
  );

  return (
    <div className="grid h-[calc(100svh-3.5rem)] min-h-[560px] grid-cols-1 md:grid-cols-[minmax(0,1fr)_264px]">
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
      {/* Conversations */}
      <aside className="hidden min-h-0 flex-col border-l bg-muted/30 md:col-start-2 md:row-start-1 md:flex">
        <div className="space-y-3 p-3 pt-4">
          <Button className="w-full justify-start" onClick={newChat}><SquarePen /> New conversation</Button>
          <InputGroup className="h-8 bg-background">
            <InputGroupAddon><Search /></InputGroupAddon>
            <InputGroupInput value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search conversations" aria-label="Search conversations" />
          </InputGroup>
        </div>
        <Eyebrow className="px-4 pb-1.5">Conversations</Eyebrow>
        <ScrollArea className="min-h-0 flex-1 px-2">
          <nav className="flex flex-col gap-0.5 pb-3" aria-label="Conversations">
            {sessionsLoading && Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="mx-1 my-1 h-11 rounded-lg" />)}
            {sessions.map((item) => {
              const active = session?.id === item.id;
              return (
                <div key={item.id} className={cn("group relative flex items-center rounded-lg transition-colors", active ? "bg-background shadow-xs ring-1 ring-border" : "hover:bg-background/70")}>
                  <button onClick={() => void openSession(item)} aria-current={active ? "true" : undefined} className="flex min-w-0 flex-1 items-start gap-2.5 px-2.5 py-2 text-left text-sm">
                    <MessageSquare className={cn("mt-0.5 size-4 shrink-0", active ? "text-foreground" : "text-muted-foreground")} />
                    <span className="grid min-w-0 flex-1">
                      <span className={cn("truncate font-medium", !active && "text-muted-foreground group-hover:text-foreground")}>{sessionTitle(item)}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {shortAge(item.updated_at)}{item.project_id && projects.find((project) => project.id === item.project_id) ? ` · ${projects.find((project) => project.id === item.project_id)!.name}` : ""}
                      </span>
                    </span>
                  </button>
                  {item.is_pinned && <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />}
                  {!item.is_read_only && <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-xs" className="mr-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100" aria-label={`Options for ${sessionTitle(item)}`}><Ellipsis /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem disabled={pinningId !== null} onSelect={() => void togglePin(item)}>
                        {item.is_pinned ? <PinOff /> : <Pin />} {item.is_pinned ? "Unpin conversation" : "Pin conversation"}
                      </DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onSelect={() => setPendingDelete(item)}><Trash2 /> Delete</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>}
                </div>
              );
            })}
            {sessionsError && (
              <div role="alert" className="space-y-2 px-3 py-4 text-xs text-muted-foreground">
                <p>Could not load conversations: {sessionsError}</p>
                <Button variant="outline" size="sm" onClick={() => void loadSessions(search)}>Try again</Button>
              </div>
            )}
            {!sessionsLoading && !sessionsError && !sessions.length && (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">{search ? `No conversations match “${search}”.` : "Your conversations will appear here."}</p>
            )}
          </nav>
        </ScrollArea>
        <div className="m-3 flex gap-2.5 rounded-lg border bg-background p-3 text-xs leading-relaxed text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          <p>The agent works on a dedicated branch. You stay in control of every pull request.</p>
        </div>
      </aside>

      {/* Conversation */}
      <section className="flex min-h-0 min-w-0 flex-col bg-background md:col-start-1 md:row-start-1">
        {conversation ? (
          <>
            <div className="flex items-center justify-between gap-3 border-b px-5 py-3 md:px-8">
              <div className="min-w-0">
                <h1 className="truncate text-base font-semibold tracking-tight">{session ? sessionTitle(session) : "New conversation"}</h1>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="relative flex size-1.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-success/60" /><span className="relative inline-flex size-1.5 rounded-full bg-success" /></span>
                  Agent ready
                  {projectId && projects.find((item) => item.id === projectId) && <><span>·</span><FolderKanban className="size-3" />{projects.find((item) => item.id === projectId)!.name}</>}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={newChat}><SquarePen /> New</Button>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              <div className="mx-auto flex w-full max-w-3xl flex-col gap-7 px-5 py-8 md:px-8">
                {loadingSession && [0, 1].map((item) => (
                  <div key={item} className="flex gap-3"><Skeleton className="size-8 rounded-lg" /><div className="flex-1 space-y-2"><Skeleton className="h-3 w-32" /><Skeleton className="h-3 w-4/5" /><Skeleton className="h-3 w-3/5" /></div></div>
                ))}
                {messages.map((message) => message.role === "user" ? (
                  <article key={message.id} className="flex flex-col items-end gap-2 animate-in fade-in slide-in-from-bottom-1 duration-300">
                    <SentAttachments items={message.attachments} />
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-secondary px-4 py-2.5 text-[15px] whitespace-pre-wrap text-secondary-foreground">{message.content}</div>
                  </article>
                ) : message.kind === "plan" ? (
                  <div key={message.id} className="flex gap-3">
                    <LogoMark size={30} className="mt-0.5 rounded-lg" />
                    <div className="min-w-0 flex-1">
                      <PlanCard message={message} disabled={sending || session?.is_read_only} onDecide={(decision, note) => decidePlan(message, decision, note)} />
                    </div>
                  </div>
                ) : (
                  <AssistantMessage key={message.id} message={message} modelLabel={message.model ? modelLabels.get(message.model) ?? message.model : null}
                    canPush={["super_admin", "developer"].includes(user.role) && user.permissions.push_branch}
                    onPushQueued={() => { void refresh().catch((reason: unknown) => toast.error(errorText(reason))); }}
                    canRaisePr={user.role === "super_admin" && user.permissions.raise_pr} disabled={sending || session?.is_read_only} />
                ))}

                {liveReply && <LiveAssistantMessage reply={liveReply} />}
                <LiveCodeChanges events={fileEdits} />

                {events.length > 0 && (
                  <div className="rounded-xl border bg-card p-4 shadow-xs">
                    <p className="mb-3 flex items-center gap-2 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                      <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-info/60" /><span className="relative inline-flex size-2 rounded-full bg-info" /></span>
                      Live run progress
                    </p>
                    <ol className="space-y-2.5">
                      {events.slice(-5).map((event) => (
                        <li key={event.id} className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 text-sm">
                          <span className="font-mono text-xs text-muted-foreground capitalize">{event.step.replaceAll("_", " ")}</span>
                          <span className="text-foreground/90">{event.message}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {error && <Alert variant="destructive"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
                <div ref={bottomRef} />
              </div>
            </ScrollArea>

            <div className="bg-gradient-to-t from-background via-background to-background/0 px-5 pt-2 pb-4 md:px-8">
              <div className="mx-auto w-full max-w-3xl">
                {session?.is_read_only ? <p role="status" className="text-center text-sm text-muted-foreground">This conversation is read-only because it belongs to another team member.</p> : composer("docked")}
                <p className="mt-2 text-center text-xs text-muted-foreground">AI can make mistakes. Review the changes and test the branch before raising a pull request.</p>
              </div>
            </div>
          </>
        ) : (
          <div className="relative flex min-h-0 flex-1 overflow-y-auto">
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,var(--color-accent),transparent_60%)] opacity-70" />
            <div className="relative m-auto flex w-full max-w-2xl flex-col items-center px-5 py-12 text-center">
              <LogoMark size={44} className="rounded-xl animate-fade-up" />
              <h1 className="mt-5 text-3xl font-semibold tracking-tight text-balance animate-fade-up md:text-4xl">What should we fix today, {firstName}?</h1>
              <p className="mt-2 max-w-md text-[15px] text-pretty text-muted-foreground animate-fade-up">
                {projects.length
                  ? <>Share a ticket and the agent will investigate across your <span className="font-medium text-foreground">{projects.length} {projects.length === 1 ? "project" : "projects"}</span>, fix it on a new branch and run your checks.</>
                  : user.permissions.onboard_projects
                    ? <>Connect a repository to get started — type <span className="font-mono text-foreground">/onboard</span> or <Link href="/onboarding?step=1" className="font-medium text-foreground underline underline-offset-4">set one up</Link>.</>
                    : <>This team has no projects yet. Ask a Super admin to onboard one — you can still ask the agent questions meanwhile.</>}
              </p>
              <div className="relative z-20 mt-8 w-full text-left animate-fade-up">
                {composer("hero")}
                <ComposerHint />
              </div>
              {error && <Alert variant="destructive" className="mt-4 text-left"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
              <div className="relative z-0 mt-7 flex flex-wrap justify-center gap-2 animate-fade-up">
                {SLASH_COMMANDS.filter((command) => command.name in starterCommands).map((command) => (
                  <Button
                    key={command.name}
                    variant="outline"
                    size="sm"
                    className="h-8 rounded-full bg-card text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      if (command.arg) {
                        setDraft(`/${command.name} `);
                        window.setTimeout(() => inputRef.current?.focus(), 0);
                      } else {
                        void submit(`/${command.name}`);
                      }
                    }}
                  >
                    <command.icon /> <span className="font-mono text-xs">/{command.name}</span> <span className="hidden sm:inline">{starterCommands[command.name]}</span>
                  </Button>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>

      <AlertDialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this conversation?</AlertDialogTitle>
            <AlertDialogDescription>
              “{pendingDelete ? sessionTitle(pendingDelete) : ""}” and its messages will be removed. Fix runs started from it are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { if (pendingDelete) void deleteSession(pendingDelete); setPendingDelete(null); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AssistantMessage({ message, modelLabel, canRaisePr, canPush, onPushQueued, disabled }: {
  message: ChatMessage; modelLabel: string | null; canRaisePr: boolean; canPush: boolean; onPushQueued: () => void; disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const tokens = (message.input_tokens ?? 0) + (message.output_tokens ?? 0);
  return (
    <article className="group flex gap-3 animate-in fade-in slide-in-from-bottom-1 duration-300">
      <LogoMark size={30} className="mt-0.5 rounded-lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm">
          <span className="font-semibold">SDLC Agent</span>
          {modelLabel && <Badge variant="outline" className="h-5 font-normal text-muted-foreground">{modelLabel}</Badge>}
          <time className="text-xs text-muted-foreground">{new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
          {tokens > 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="text-xs text-muted-foreground tabular-nums opacity-0 transition-opacity group-hover:opacity-100">{tokens.toLocaleString()} tokens</span>
              </TooltipTrigger>
              <TooltipContent>{(message.input_tokens ?? 0).toLocaleString()} in · {(message.output_tokens ?? 0).toLocaleString()} out</TooltipContent>
            </Tooltip>
          )}
        </div>
        <ToolSteps steps={stepsFromCalls(message.data?.tool_calls)} />
        <Markdown className="mt-1">{message.content}</Markdown>
        {message.data?.pull_request && <PullRequestCard approval={message.data.pull_request} canCreate={canRaisePr} disabled={disabled} />}
        {message.data?.push_approval && <PushRunCard key={`${message.data.push_approval.run_id}:${message.data.push_approval.revision}`}
          approval={message.data.push_approval} canPush={canPush} disabled={disabled} onQueued={onPushQueued} />}
        <div className="mt-2 flex items-center gap-1">
          {message.run_id && !message.data?.pull_request && !message.data?.push_approval && <Button variant="outline" size="sm" asChild><Link href={`/runs/${message.run_id}`}>View fix run <ArrowUpRight /></Link></Button>}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                aria-label="Copy reply"
                onClick={() => { void navigator.clipboard.writeText(message.content); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }}
              >
                {copied ? <Check /> : <Copy />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{copied ? "Copied" : "Copy"}</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </article>
  );
}

function LiveAssistantMessage({ reply }: { reply: LiveReply }) {
  const working = !reply.stopped;
  return (
    <article className="flex gap-3" aria-busy={working}>
      <LogoMark size={30} className="mt-0.5 rounded-lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm">
          <span className="font-semibold">SDLC Agent</span>
          <span className="text-xs text-muted-foreground">{reply.stopped ? "Stopped" : reply.steps.some((step) => step.status === "running") ? "Working…" : reply.text ? "Writing…" : "Thinking…"}</span>
        </div>
        <ToolSteps steps={reply.steps} live={working} />
        {reply.text ? (
          <Markdown className="mt-1">{reply.text}</Markdown>
        ) : working && (
          <span className="mt-2.5 flex gap-1" aria-hidden="true">
            {[0, 150, 300].map((delay) => <span key={delay} className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60" style={{ animationDelay: `${delay}ms` }} />)}
          </span>
        )}
      </div>
    </article>
  );
}

/** Markdown reduced to readable text for the screen-reader announcement, capped so long replies stay short. */
function plainText(markdown: string): string {
  const text = markdown.replace(/```[\s\S]*?```/g, " (code block) ").replace(/[`*_#>|~]+/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  return text.length > 600 ? `${text.slice(0, 600)}… (continues on screen)` : text;
}
