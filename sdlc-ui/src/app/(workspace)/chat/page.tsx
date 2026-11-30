"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowUp,
  ArrowUpRight,
  Cable,
  ListTodo,
  LockKeyhole,
  MessageSquare,
  SquarePen,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  UserRound,
} from "lucide-react";
import { api, type ChatMessage, type ChatProgress, type ChatSession } from "@/lib/api";
import { shortAge } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Eyebrow, LogoMark } from "../../components/ui";

const suggestions = [
  { title: "Fix a ticket", detail: "Share a Jira or Azure Boards ID", icon: ListTodo, prompt: "I need help with ticket " },
  { title: "Connect a project", detail: "Set up a repository for your team", icon: Cable, prompt: "Connect a project" },
  { title: "Check a run", detail: "See the status of an existing fix", icon: Activity, prompt: "Check a run" },
];

function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

const sessionTitle = (session: ChatSession) => (session.title === "New chat" ? "New conversation" : session.title);

export default function ChatPage() {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [session, setSession] = useState<ChatSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [events, setEvents] = useState<ChatProgress[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastEventId = useRef(0);

  const openSession = useCallback(async (next: ChatSession) => {
    setSession(next);
    setMessages([]);
    setEvents([]);
    lastEventId.current = 0;
    setError("");
    try {
      const { items } = await api.chatMessages(next.id);
      setMessages(items);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  const createSession = useCallback(async () => {
    setCreating(true);
    setError("");
    try {
      const result = await api.createChatSession();
      setSessions((current) => [result.session, ...current]);
      setSession(result.session);
      setMessages(result.messages);
      setEvents([]);
      lastEventId.current = 0;
      inputRef.current?.focus();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setCreating(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void api.chatSessions().then(async ({ items }) => {
      if (!active) return;
      setSessions(items);
      const requested = new URLSearchParams(window.location.search).get("c");
      const initial = items.find((item) => item.id === requested) ?? items[0];
      if (initial) await openSession(initial);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [openSession]);

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    const lastMessage = messages.reduce((max, message) => Math.max(max, message.id), 0);
    void api.streamChat(session.id, lastMessage, lastEventId.current, {
      onMessage: (message) => setMessages((current) => mergeMessages(current, [message])),
      onProgress: (event) => {
        lastEventId.current = Math.max(lastEventId.current, event.id);
        setEvents((current) => current.some((item) => item.id === event.id) ? current : [...current, event].slice(-30));
      },
    }, controller.signal).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => controller.abort();
  }, [session, messages.length]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, events, sending]);

  async function sendMessage(content: string) {
    const text = content.trim();
    if (!text || !session || sending) return;
    setDraft("");
    setSending(true);
    setError("");
    const optimistic: ChatMessage = { id: -Date.now(), role: "user", content: text, run_id: null, created_at: new Date().toISOString() };
    setMessages((current) => [...current, optimistic]);
    try {
      const result = await api.sendChatMessage(session.id, text);
      setMessages((current) => mergeMessages(current.filter((message) => message.id !== optimistic.id), result.items));
      setSessions((current) => current.map((item) => item.id === session.id
        ? { ...item, title: item.title === "New chat" ? text.slice(0, 60) : item.title, updated_at: new Date().toISOString() }
        : item));
    } catch (reason) {
      setMessages((current) => current.filter((message) => message.id !== optimistic.id));
      setDraft(text);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSending(false);
    }
  }

  function applySuggestion(prompt: string) {
    setDraft(prompt);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(prompt.length, prompt.length);
    }, 0);
  }

  const empty = !messages.length && !events.length;

  return (
    <div className="grid h-[calc(100svh-3.5rem)] min-h-[560px] grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)]">
      {/* Conversations */}
      <aside className="hidden min-h-0 flex-col border-r bg-muted/30 md:flex">
        <div className="flex items-center justify-between px-4 pt-5 pb-3">
          <Eyebrow>Your conversations</Eyebrow>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={() => void createSession()} disabled={creating} aria-label="New conversation"><SquarePen /></Button>
            </TooltipTrigger>
            <TooltipContent>New conversation</TooltipContent>
          </Tooltip>
        </div>
        <div className="px-3">
          <Button variant="outline" className="w-full justify-start bg-background" onClick={() => void createSession()} disabled={creating}>
            <SquarePen /> New conversation
          </Button>
        </div>
        <ScrollArea className="mt-3 min-h-0 flex-1 px-3">
          <nav className="flex flex-col gap-0.5 pb-3" aria-label="Conversations">
            {loading && Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="my-1 h-11 w-full rounded-lg" />)}
            {sessions.map((item) => {
              const active = session?.id === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => void openSession(item)}
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
                    active ? "bg-background text-foreground shadow-xs ring-1 ring-border" : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
                  )}
                >
                  <MessageSquare className="mt-0.5 size-4 shrink-0 opacity-70" />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate font-medium">{sessionTitle(item)}</span>
                    <span className="text-xs text-muted-foreground">{shortAge(item.updated_at)}</span>
                  </span>
                </button>
              );
            })}
            {!loading && !sessions.length && <p className="px-2 py-6 text-center text-xs text-muted-foreground">Your conversations will appear here.</p>}
          </nav>
        </ScrollArea>
        <div className="m-3 flex gap-2.5 rounded-lg border bg-background p-3 text-xs leading-relaxed text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          <p>The agent works on a dedicated branch. You stay in control of every pull request.</p>
        </div>
      </aside>

      {/* Conversation */}
      <section className="flex min-h-0 min-w-0 flex-col bg-background">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4 md:px-8">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
              <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-success/60" /><span className="relative inline-flex size-2 rounded-full bg-success" /></span>
              Agent ready
            </p>
            <h1 className="mt-1 truncate text-lg font-semibold tracking-tight md:text-xl">
              {session ? (session.title === "New chat" ? "What are we working on?" : session.title) : "Your agent chat"}
            </h1>
            <p className="text-sm text-muted-foreground">Share a ticket number, ask about a project, or tell the agent what you need.</p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="md:hidden" onClick={() => void createSession()} disabled={creating}><SquarePen /> New</Button>
            <Button variant="ghost" size="sm" asChild className="text-muted-foreground"><Link href="/integrations"><Cable /> Manage connected tools <ArrowUpRight /></Link></Button>
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6 md:px-8">
            {loading ? (
              <div className="space-y-6">
                {[0, 1, 2].map((item) => (
                  <div key={item} className="flex gap-3"><Skeleton className="size-8 rounded-lg" /><div className="flex-1 space-y-2"><Skeleton className="h-3 w-32" /><Skeleton className="h-3 w-4/5" /><Skeleton className="h-3 w-3/5" /></div></div>
                ))}
              </div>
            ) : empty ? (
              <div className="flex flex-col items-center py-10 text-center animate-fade-up">
                <span className="grid size-12 place-items-center rounded-xl border bg-card text-muted-foreground shadow-xs"><Sparkles className="size-5" /></span>
                <h2 className="mt-4 text-xl font-semibold tracking-tight">Start with the work, not the prompt.</h2>
                <p className="mt-1 text-sm text-muted-foreground">Give me a ticket ID and I&apos;ll bring the context into the conversation.</p>
                {!session && <Button className="mt-5" onClick={() => void createSession()} disabled={creating}>{creating ? "Opening…" : "Start a conversation"}</Button>}
                <div className="mt-8 grid w-full gap-3 sm:grid-cols-3">
                  {suggestions.map((item) => (
                    <button
                      key={item.title}
                      onClick={() => applySuggestion(item.prompt)}
                      disabled={!session}
                      className="group relative flex flex-col items-start gap-1 rounded-xl border bg-card p-4 text-left shadow-xs transition-all hover:-translate-y-0.5 hover:border-ring/40 hover:shadow-md disabled:pointer-events-none disabled:opacity-60"
                    >
                      <item.icon className="mb-2 size-4 text-muted-foreground" />
                      <span className="text-sm font-medium">{item.title}</span>
                      <span className="text-xs text-muted-foreground">{item.detail}</span>
                      <ArrowUpRight className="absolute top-3.5 right-3.5 size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {messages.map((message) => (
              <article key={message.id} className="flex gap-3 animate-in fade-in slide-in-from-bottom-1 duration-300">
                {message.role === "assistant"
                  ? <LogoMark size={32} className="rounded-lg" />
                  : <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"><UserRound className="size-4" /></span>}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2 text-sm">
                    <span className="font-semibold">{message.role === "assistant" ? "SDLC Agent" : "You"}</span>
                    <time className="text-xs text-muted-foreground">{new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
                  </div>
                  <p className="mt-1 text-[15px] leading-relaxed whitespace-pre-wrap text-foreground/90">{message.content}</p>
                  {message.run_id && (
                    <Button variant="outline" size="sm" asChild className="mt-2"><Link href={`/runs/${message.run_id}`}>View fix run <ArrowUpRight /></Link></Button>
                  )}
                </div>
              </article>
            ))}

            {sending && (
              <div className="flex items-center gap-3 text-sm text-muted-foreground">
                <LogoMark size={32} className="rounded-lg" />
                <span className="flex gap-1" aria-hidden="true">{[0, 150, 300].map((delay) => <span key={delay} className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60" style={{ animationDelay: `${delay}ms` }} />)}</span>
                The agent is working through your request…
              </div>
            )}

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

            {error && (
              <Alert variant="destructive">
                <TriangleAlert />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div ref={bottomRef} />
          </div>
        </ScrollArea>

        <div className="border-t bg-background/80 px-5 pt-3 pb-4 backdrop-blur md:px-8">
          <form
            className="mx-auto w-full max-w-3xl rounded-xl border bg-card shadow-xs transition-shadow focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20"
            onSubmit={(event) => { event.preventDefault(); void sendMessage(draft); }}
          >
            <Textarea
              ref={inputRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void sendMessage(draft); } }}
              placeholder={session ? "Tell the agent what you’re working on…" : "Start a conversation to message the agent"}
              rows={2}
              disabled={!session || sending}
              aria-label="Message the agent"
              className="max-h-48 min-h-14 resize-none border-0 bg-transparent px-4 pt-3 text-[15px] shadow-none focus-visible:ring-0 dark:bg-transparent"
            />
            <div className="flex items-center justify-between gap-3 px-3 pb-3">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><LockKeyhole className="size-3.5" /> Your code stays in an isolated workspace</span>
              <div className="flex items-center gap-2">
                <span className="hidden items-center gap-1 text-xs text-muted-foreground sm:flex"><Kbd>Enter</Kbd> to send</span>
                <Button type="submit" size="icon-sm" disabled={!draft.trim() || sending || !session} aria-label="Send message"><ArrowUp /></Button>
              </div>
            </div>
          </form>
          <p className="mt-2 text-center text-xs text-muted-foreground">AI can make mistakes. Review all changes and test the branch before raising a pull request.</p>
        </div>
      </section>
    </div>
  );
}
