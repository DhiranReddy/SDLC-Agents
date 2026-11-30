"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Cable,
  ListTodo,
  LockKeyhole,
  MessageSquare,
  MessageSquarePlus,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  UserRound,
} from "lucide-react";
import { api, type ChatMessage, type ChatProgress, type ChatSession } from "@/lib/api";
import { UiIcon } from "../../components/ui-icon";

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
      if (items[0]) await openSession(items[0]);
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
  }, [messages, events]);

  async function sendMessage(content: string) {
    const text = content.trim();
    if (!text || !session || sending) return;
    setDraft("");
    setSending(true);
    setError("");
    const optimistic: ChatMessage = {
      id: -Date.now(),
      role: "user",
      content: text,
      run_id: null,
      created_at: new Date().toISOString(),
    };
    setMessages((current) => [...current, optimistic]);
    try {
      const result = await api.sendChatMessage(session.id, text);
      setMessages((current) => mergeMessages(current.filter((message) => message.id !== optimistic.id), result.items));
      const updated = result.items.find((message) => message.role === "assistant");
      if (updated?.content) {
        setSessions((current) => current.map((item) => item.id === session.id ? { ...item, title: item.title === "New chat" ? updated.content.slice(0, 60) : item.title, updated_at: updated.created_at } : item));
      }
    } catch (reason) {
      setMessages((current) => current.filter((message) => message.id !== optimistic.id));
      setDraft(text);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSending(false);
    }
  }

  if (loading) return <div className="empty-panel">Opening your agent chat…</div>;

  return (
    <div className="chat-layout">
      <aside className="chat-history">
        <div className="chat-history-heading"><span className="section-overline">YOUR CONVERSATIONS</span><button className="icon-button" onClick={() => void createSession()} disabled={creating} aria-label="New conversation" title="New conversation"><UiIcon icon={MessageSquarePlus} size={15} /></button></div>
        <button className="new-chat-button" onClick={() => void createSession()} disabled={creating}><UiIcon icon={MessageSquarePlus} size={15} /> New conversation</button>
        <div className="history-list">
          {sessions.map((item) => (
            <button key={item.id} className={session?.id === item.id ? "history-item selected" : "history-item"} onClick={() => void openSession(item)}>
              <span className="history-glyph"><UiIcon icon={MessageSquare} size={14} /></span><span>{item.title === "New chat" ? "New conversation" : item.title}</span>
            </button>
          ))}
          {!sessions.length && <p className="history-empty">Your conversations will appear here.</p>}
        </div>
        <div className="chat-safety-note"><UiIcon icon={ShieldCheck} size={15} /><p>The agent works on a dedicated branch. You stay in control of every pull request.</p></div>
      </aside>
      <section className="chat-main">
        <div className="chat-heading">
          <div><span className="agent-presence"><i /> AGENT READY</span><h1>{session?.title === "New chat" ? "What are we working on?" : session?.title || "Your agent chat"}</h1><p>Share a ticket number, ask about a project, or tell the agent what you need.</p></div>
          <Link className="chat-context-link" href="/integrations"><UiIcon icon={Cable} size={14} /> Manage connected tools <UiIcon icon={ArrowUpRight} size={13} /></Link>
        </div>
        <div className="chat-transcript">
          {!messages.length && !events.length && (
            <div className="chat-empty-state">
              <div className="chat-empty-mark"><UiIcon icon={Sparkles} size={22} /></div>
              <h2>Start with the work, not the prompt.</h2>
              <p>Give me a ticket ID and I&apos;ll bring the context into the conversation.</p>
              {!session && <button className="button button-dark start-chat-button" onClick={() => void createSession()} disabled={creating}>{creating ? "Opening…" : "Start a conversation"} <UiIcon icon={ArrowRight} size={14} /></button>}
              <div className="suggestion-grid">
                {suggestions.map((item) => <button key={item.title} onClick={() => setDraft(item.prompt)}><UiIcon icon={item.icon} size={15} /><strong>{item.title}</strong><span>{item.detail}</span><i><UiIcon icon={ArrowUpRight} size={13} /></i></button>)}
              </div>
            </div>
          )}
          {messages.map((message) => (
            <article className={`chat-message ${message.role}`} key={message.id}>
              <span className={message.role === "assistant" ? "message-avatar agent-avatar" : "message-avatar user-message-avatar"}>{message.role === "assistant" ? "s" : <UiIcon icon={UserRound} size={15} />}</span>
              <div className="message-content"><span className="message-author">{message.role === "assistant" ? "SDLC Agent" : "You"} <time>{new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></span><p>{message.content}</p>{message.run_id && <Link className="message-run-link" href={`/runs/${message.run_id}`}>View fix run <UiIcon icon={ArrowUpRight} size={13} /></Link>}</div>
            </article>
          ))}
          {sending && <div className="agent-thinking"><span className="thinking-dots"><i /><i /><i /></span> The agent is working through your request…</div>}
          {events.length > 0 && (
            <div className="chat-progress-card"><div className="progress-card-heading"><span className="progress-pulse" /> LIVE RUN PROGRESS</div>{events.slice(-5).map((event) => <div className="progress-event" key={event.id}><span>{event.step.replaceAll("_", " ")}</span><p>{event.message}</p></div>)}</div>
          )}
          {error && <div className="chat-error"><UiIcon icon={TriangleAlert} size={15} />{error}</div>}
          <div ref={bottomRef} />
        </div>
        <form className="chat-composer" onSubmit={(event) => { event.preventDefault(); void sendMessage(draft); }}>
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void sendMessage(draft); } }} placeholder="Tell the agent what you’re working on…" rows={2} disabled={!session || sending} />
          <div className="composer-bottom"><span><UiIcon icon={LockKeyhole} size={13} /> Your code stays in an isolated workspace</span><button className="send-button" type="submit" disabled={!draft.trim() || sending || !session} aria-label="Send message"><UiIcon icon={ArrowUp} size={17} /></button></div>
        </form>
        <div className="chat-disclaimer">AI can make mistakes. Review all changes and test the branch before raising a pull request.</div>
      </section>
    </div>
  );
}
