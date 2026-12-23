"use client";

import { forwardRef, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, Copy, Cpu, FolderKanban, FolderPlus, Globe, KeyRound, Paperclip, Plug, Server, ListChecks, Square } from "lucide-react";
import { toast } from "sonner";
import type { ChatOptions, Project } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ATTACHMENT_ACCEPT, PendingAttachments, type PendingAttachment } from "./attachments";
import { findCommand, matchCommands, type SlashAction, type SlashCommand } from "./slash-commands";

export type ComposerMenu = "model" | "tools" | "project" | null;

interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (raw: string) => void;
  onAction: (action: SlashAction) => void;
  sending: boolean;
  variant: "hero" | "docked";
  options: ChatOptions | null;
  model: string;
  onModelChange: (id: string) => void;
  onConnectClaude: (apiKey: string) => Promise<void>;
  onDisconnectClaude: () => Promise<void>;
  onConnectGitHubCopilot: () => Promise<void>;
  onRefreshModels: () => Promise<void>;
  toolGroups: string[];
  onToolGroupsChange: (ids: string[]) => void;
  /** Enabled external (organisation-added) MCP servers. */
  mcpServers: string[];
  onMcpServersChange: (ids: string[]) => void;
  projects: Project[];
  projectId: string | null;
  onProjectChange: (id: string | null) => void;
  /** Shown as "Onboard projects…" at the bottom of the project menu when the user may onboard projects. */
  onOnboardProjects?: () => void;
  openMenu: ComposerMenu;
  onOpenMenuChange: (menu: ComposerMenu) => void;
  lastUserMessage?: string;
  attachments: PendingAttachment[];
  onAddFiles: (files: File[]) => void;
  onRemoveAttachment: (key: string) => void;
  /** The agent is replying; the send button becomes Stop. */
  streaming: boolean;
  onStop: () => void;
}

const chip = "h-8 gap-1.5 rounded-full px-3 text-xs font-medium text-muted-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground";

export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer(props, ref) {
  const { value, onChange, onSubmit, onAction, sending, variant, options, model, toolGroups, projects, projectId, openMenu, onOpenMenuChange } = props;
  const { attachments, onAddFiles, streaming } = props;
  const [cursor, setCursor] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [connectClaudeOpen, setConnectClaudeOpen] = useState(false);
  const [claudeApiKey, setClaudeApiKey] = useState("");
  const [modelConnectionBusy, setModelConnectionBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploading = attachments.some((item) => item.status === "uploading");
  const canSend = (Boolean(value.trim()) || attachments.some((item) => item.status === "ready")) && !uploading && !sending;

  const typingCommand = /^\/([a-z-]*)$/i.exec(value);
  const suggestions = useMemo(() => (typingCommand ? matchCommands(typingCommand[1]) : []), [typingCommand?.[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  const menuOpen = Boolean(typingCommand) && !dismissed && suggestions.length > 0;
  const argMatch = /^\/([a-z-]+)\s+(.*)$/is.exec(value);
  const argCommand = argMatch ? findCommand(argMatch[1]) : undefined;

  useEffect(() => setCursor(0), [typingCommand?.[1]]);
  // Only reset when the menu was actually dismissed: an unconditional setState here schedules a sync re-render on
  // every keystroke, and React counts those as nested updates until it throws "Maximum update depth exceeded" (#185)
  // and drops the keystroke.
  const leftCommand = !value.startsWith("/");
  useEffect(() => {
    if (leftCommand && dismissed) setDismissed(false);
  }, [leftCommand, dismissed]);

  const listboxId = useId();
  const optionId = (index: number) => `${listboxId}-option-${index}`;
  const commandGroups = useMemo(() => {
    const groups: Array<{ group: SlashCommand["group"]; items: Array<{ command: SlashCommand; index: number }> }> = [];
    suggestions.forEach((command, index) => {
      const last = groups[groups.length - 1];
      if (last?.group === command.group) last.items.push({ command, index });
      else groups.push({ group: command.group, items: [{ command, index }] });
    });
    return groups;
  }, [suggestions]);
  useEffect(() => {
    if (menuOpen) document.getElementById(optionId(cursor))?.scrollIntoView?.({ block: "nearest" });
  }, [menuOpen, cursor]); // eslint-disable-line react-hooks/exhaustive-deps

  const builtInServers = options?.mcp_servers.filter((server) => !server.external) ?? [];
  const externalServers = options?.mcp_servers.filter((server) => server.external) ?? [];
  const allGroups = builtInServers.flatMap((server) => server.tool_groups);
  const enabledExternal = externalServers.filter((server) => props.mcpServers.includes(server.id)).length;
  const modelLabel = options?.models.find((item) => item.id === model)?.label ?? "Model";
  const modelConnections = options?.model_connections;
  const project = projects.find((item) => item.id === projectId);

  function choose(command: SlashCommand) {
    if (command.action) {
      onChange("");
      onAction(command.action);
    } else if (command.arg) {
      onChange(`/${command.name} `);
    } else {
      onSubmit(`/${command.name}`);
    }
  }

  async function connectClaude(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!claudeApiKey.trim()) return;
    setModelConnectionBusy(true);
    try {
      await props.onConnectClaude(claudeApiKey.trim());
      setClaudeApiKey("");
      setConnectClaudeOpen(false);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setModelConnectionBusy(false);
    }
  }

  async function disconnectClaude() {
    setModelConnectionBusy(true);
    try {
      await props.onDisconnectClaude();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setModelConnectionBusy(false);
    }
  }

  async function connectCopilot() {
    setModelConnectionBusy(true);
    try {
      await props.onConnectGitHubCopilot();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setModelConnectionBusy(false);
    }
  }

  async function refreshModelCatalog() {
    setModelConnectionBusy(true);
    try {
      await props.onRefreshModels();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setModelConnectionBusy(false);
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (menuOpen) {
      if (event.key === "ArrowDown") { event.preventDefault(); setCursor((index) => (index + 1) % suggestions.length); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); setCursor((index) => (index - 1 + suggestions.length) % suggestions.length); return; }
      if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); choose(suggestions[cursor]); return; }
      if (event.key === "Escape") { event.preventDefault(); setDismissed(true); return; }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (canSend) onSubmit(value);
    }
    if (event.key === "ArrowUp" && !value && props.lastUserMessage) {
      event.preventDefault();
      onChange(props.lastUserMessage);
    }
  }

  return (
    <div className="relative z-20 w-full">
      {menuOpen && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Commands"
          className={cn(
            "absolute inset-x-0 z-50 max-h-80 overflow-y-auto rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg",
            variant === "hero" ? "top-full mt-2" : "bottom-full mb-2",
          )}
        >
          {commandGroups.map(({ group, items }) => (
            <div key={group} role="group" aria-labelledby={`${listboxId}-${group}`}>
              <p id={`${listboxId}-${group}`} className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{group}</p>
              {items.map(({ command, index }) => (
                <div
                  key={command.name}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === cursor}
                  onMouseEnter={() => setCursor(index)}
                  onMouseDown={(event) => { event.preventDefault(); choose(command); }}
                  className={cn("flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm", index === cursor ? "bg-accent text-accent-foreground" : "text-foreground")}
                >
                  <span className="grid size-7 shrink-0 place-items-center rounded-md border bg-background text-muted-foreground" aria-hidden="true"><command.icon className="size-3.5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="font-mono text-[13px] font-medium">/{command.name}</span>
                    {command.arg && <span className="ml-1.5 font-mono text-xs text-muted-foreground">&lt;{command.arg.name}&gt;</span>}
                    <span className="block truncate text-xs text-muted-foreground">{command.description}</span>
                  </span>
                  {index === cursor && <Kbd aria-hidden="true">{command.arg ? "Tab" : "Enter"}</Kbd>}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      <form
        onSubmit={(event) => { event.preventDefault(); if (canSend) onSubmit(value); }}
        onDragEnter={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={(event) => {
          setDragging(false);
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          onAddFiles([...event.dataTransfer.files]);
        }}
        className={cn(
          "relative rounded-2xl border bg-card shadow-sm transition-[box-shadow,border-color] focus-within:border-ring/70 focus-within:ring-4 focus-within:ring-ring/15",
          variant === "hero" && "shadow-md",
          dragging && "border-ring ring-4 ring-ring/20",
        )}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl bg-card/90 text-sm font-medium text-muted-foreground">
            <span className="flex items-center gap-2"><Paperclip className="size-4" /> Drop files to attach</span>
          </div>
        )}
        <PendingAttachments items={attachments} onRemove={props.onRemoveAttachment} />
        {argCommand?.arg && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 pt-3 text-xs text-muted-foreground">
            <Badge variant="secondary" className="font-mono">/{argCommand.name}</Badge>
            <span>{argCommand.description}</span>
            {!argMatch?.[2].trim() && <span>Enter {argCommand.arg.name}{argCommand.arg.required ? "" : " (optional)"}</span>}
          </div>
        )}
        <Textarea
          ref={ref}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            if (!files.length) return;
            event.preventDefault();
            onAddFiles(files);
          }}
          rows={variant === "hero" ? 3 : 1}
          placeholder={variant === "hero" ? "Ask about a ticket, a project or a fix run — or type / for commands" : "Reply to the agent… (type / for commands)"}
          aria-label="Message the agent"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? listboxId : undefined}
          aria-activedescendant={menuOpen ? optionId(cursor) : undefined}
          className={cn(
            "max-h-56 resize-none border-0 bg-transparent px-4 pt-3.5 text-[15px] shadow-none focus-visible:ring-0 dark:bg-transparent",
            variant === "hero" ? "min-h-20" : "min-h-12",
          )}
        />
        <div className="flex min-w-0 items-center gap-1 px-2.5 pb-2.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="hidden rounded-full text-muted-foreground sm:inline-flex" aria-label="Commands" onClick={() => { onChange("/"); setDismissed(false); }}>
                <ListChecks />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Commands <Kbd className="ml-1">/</Kbd></TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="rounded-full text-muted-foreground" aria-label="Attach files" onClick={() => fileInput.current?.click()}>
                <Paperclip />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Attach images or text files (or paste / drop them)</TooltipContent>
          </Tooltip>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept={ATTACHMENT_ACCEPT}
            className="hidden"
            onChange={(event) => {
              if (event.target.files?.length) onAddFiles([...event.target.files]);
              event.target.value = "";
            }}
          />

          <DropdownMenu open={openMenu === "model"} onOpenChange={(open) => onOpenMenuChange(open ? "model" : null)}>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className={chip} aria-label={`Model: ${modelLabel}`}>
                <Cpu /> <span className="max-w-24 truncate sm:max-w-32">{modelLabel}</span> <ChevronDown className="opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-80">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Model</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={model} onValueChange={props.onModelChange}>
                {(["anthropic", "azure_openai", "openai_compatible", "copilot"] as const).map((provider) => {
                  const group = options?.models.filter((item) => (item.provider ?? (item.id.startsWith("azure:") ? "azure_openai" : item.id.startsWith("oc:") ? "openai_compatible" : "anthropic")) === provider) ?? [];
                  if (!group.length) return null;
                  const groupLabel = provider === "anthropic" ? "Anthropic"
                    : provider === "azure_openai" ? "Azure OpenAI"
                      : provider === "copilot" ? "GitHub Copilot"
                        : options?.models.find((item) => item.provider === provider)?.label.match(/\(([^()]*)\)$/)?.[1] ?? "OpenAI-compatible";
                  return (
                    <div key={provider} role="group" aria-label={groupLabel}>
                      {options!.models.length > group.length && (
                        <p className="px-2 pt-2 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{groupLabel}</p>
                      )}
                      {group.map((item) => (
                        <DropdownMenuRadioItem key={item.id} value={item.id} className="py-2">
                          <span className="grid">
                            <span className="flex items-center gap-2 font-medium">{item.label}{item.is_default && <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">Default</Badge>}</span>
                            <span className="font-mono text-[11px] text-muted-foreground">{item.id}</span>
                          </span>
                        </DropdownMenuRadioItem>
                      ))}
                    </div>
                  );
                })}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">Connect your models</DropdownMenuLabel>
              {modelConnections?.anthropic.connected ? (
                <div className="flex items-center justify-between gap-2 px-2 py-1.5">
                  <span className="min-w-0 text-xs text-muted-foreground">Claude API · {modelConnections.anthropic.model_count} models</span>
                  <DropdownMenuItem disabled={modelConnectionBusy} onSelect={(event) => { event.preventDefault(); void disconnectClaude(); }} className="h-7 px-2 text-xs">
                    Disconnect
                  </DropdownMenuItem>
                </div>
              ) : (
                <DropdownMenuItem onSelect={(event) => { event.preventDefault(); setConnectClaudeOpen(true); }}>
                  <KeyRound /> Connect Claude API key
                </DropdownMenuItem>
              )}
              {modelConnections?.github_copilot.connected ? (
                <div className="px-2 py-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 truncate">GitHub Copilot · {modelConnections.github_copilot.account_name ?? "connected"}</span>
                    <Button type="button" variant="ghost" size="xs" disabled={modelConnectionBusy} onClick={() => void refreshModelCatalog()}>
                      {modelConnectionBusy ? <Spinner /> : "Refresh"}
                    </Button>
                  </div>
                  {modelConnections.github_copilot.error && <p className="pt-1 text-[11px] text-destructive">{modelConnections.github_copilot.error}</p>}
                  {!modelConnections.github_copilot.error && <p className="pt-1 text-[11px]">{modelConnections.github_copilot.model_count} available models</p>}
                </div>
              ) : (
                <DropdownMenuItem disabled={modelConnectionBusy} onSelect={(event) => { event.preventDefault(); void connectCopilot(); }}>
                  {modelConnectionBusy ? <Spinner /> : <Plug />} Connect GitHub Copilot
                </DropdownMenuItem>
              )}
              {!modelConnections && <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading your provider connections…</p>}
              <p className="px-2 py-1.5 text-[11px] text-muted-foreground">
                Claude API usage is billed separately; Claude.ai Pro/Max plans do not include API access.
              </p>
            </DropdownMenuContent>
          </DropdownMenu>
          <Dialog open={connectClaudeOpen} onOpenChange={(open) => { setConnectClaudeOpen(open); if (!open) setClaudeApiKey(""); }}>
            <DialogContent>
              <form onSubmit={(event) => void connectClaude(event)}>
                <DialogHeader>
                  <DialogTitle>Connect your Claude API account</DialogTitle>
                  <DialogDescription>
                    Use an Anthropic API key. Model usage is billed to your Anthropic API account, not a Claude.ai Pro or Max subscription.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-2 py-4">
                  <label htmlFor="anthropic-api-key" className="text-sm font-medium">Anthropic API key</label>
                  <Input
                    id="anthropic-api-key"
                    type="password"
                    autoComplete="new-password"
                    value={claudeApiKey}
                    onChange={(event) => setClaudeApiKey(event.target.value)}
                    placeholder="sk-ant-…"
                    maxLength={512}
                    required
                  />
                  <a className="text-xs text-muted-foreground underline underline-offset-4" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">
                    Create an API key in Anthropic Console
                  </a>
                </div>
                <DialogFooter>
                  <Button type="button" variant="outline" disabled={modelConnectionBusy} onClick={() => setConnectClaudeOpen(false)}>Cancel</Button>
                  <Button type="submit" disabled={!claudeApiKey.trim() || modelConnectionBusy}>
                    {modelConnectionBusy && <Spinner />} Connect and load models
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>

          <Popover open={openMenu === "tools"} onOpenChange={(open) => onOpenMenuChange(open ? "tools" : null)}>
            <PopoverTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className={chip}>
                <Plug /> <span className="hidden sm:inline">Tools</span><span className="sr-only sm:hidden">Tools</span>{" "}
                <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums">{toolGroups.length + enabledExternal}/{allGroups.length + externalServers.length || "–"}</span>
                <span className="sr-only"> enabled</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="max-h-[min(36rem,var(--radix-popover-content-available-height))] w-80 overflow-y-auto p-0">
              <div className="p-3">
                <p className="text-sm font-medium">Tools</p>
                <p className="text-xs text-muted-foreground">Choose what the agent may do in this chat. It acts only through these MCP tools.</p>
              </div>
              <Separator />
              {builtInServers.map((server) => (
                <div key={server.id} className="p-2">
                  <div className="flex items-center gap-2 px-1.5 pb-1.5">
                    <Server className="size-3.5 text-muted-foreground" />
                    <span className="text-xs font-semibold">{server.label}</span>
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px]">MCP · built in</Badge>
                  </div>
                  {server.tool_groups.map((group) => {
                    const enabled = toolGroups.includes(group.id);
                    return (
                      <label key={group.id} className="flex cursor-pointer items-start gap-3 rounded-lg px-1.5 py-2 hover:bg-accent/60">
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{group.label}</span>
                          <span className="block text-xs text-muted-foreground">{group.description}</span>
                        </span>
                        <Switch
                          checked={enabled}
                          onCheckedChange={(checked) => props.onToolGroupsChange(checked ? [...toolGroups, group.id] : toolGroups.filter((id) => id !== group.id))}
                          aria-label={group.label}
                        />
                      </label>
                    );
                  })}
                </div>
              ))}
              {externalServers.length > 0 && (
                <>
                  <Separator />
                  <div className="p-2">
                    <div className="flex items-center gap-2 px-1.5 pb-1.5">
                      <Globe className="size-3.5 text-muted-foreground" />
                      <span className="text-xs font-semibold">External servers</span>
                      <Badge variant="outline" className="h-4 px-1.5 text-[10px]">MCP · your org</Badge>
                    </div>
                    {externalServers.map((server) => {
                      const enabled = props.mcpServers.includes(server.id);
                      const count = server.tools?.length ?? 0;
                      return (
                        <label key={server.id} className="flex cursor-pointer items-start gap-3 rounded-lg px-1.5 py-2 hover:bg-accent/60">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-mono text-[13px] font-medium">{server.label}</span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {server.description.replace(/^External MCP server · /, "")} · {count ? `${count} tool${count === 1 ? "" : "s"}` : "not tested"}
                            </span>
                          </span>
                          <Switch
                            checked={enabled}
                            onCheckedChange={(checked) => props.onMcpServersChange(checked ? [...props.mcpServers, server.id] : props.mcpServers.filter((id) => id !== server.id))}
                            aria-label={server.label}
                          />
                        </label>
                      );
                    })}
                    <p className="px-1.5 pt-1 text-[11px] text-muted-foreground">Added by your team's Super admins. Their output is treated as untrusted.</p>
                  </div>
                </>
              )}
              <Separator />
              <div className="flex items-center justify-between gap-2 p-3">
                <span className="text-xs text-muted-foreground">Use these tools from VS Code or any MCP client</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!options}
                  onClick={() => { void navigator.clipboard.writeText(options?.external_mcp_url ?? ""); toast.success("MCP endpoint copied", { description: options?.external_mcp_url }); }}
                >
                  <Copy /> Endpoint
                </Button>
              </div>
            </PopoverContent>
          </Popover>

          <DropdownMenu open={openMenu === "project"} onOpenChange={(open) => onOpenMenuChange(open ? "project" : null)}>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className={cn(chip, project && "bg-secondary text-foreground")} aria-label={`Project in focus: ${project?.name ?? "Any project"}`}>
                <FolderKanban /> <span className="hidden max-w-36 truncate sm:inline">{project?.name ?? "Any project"}</span> <ChevronDown className="opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Focus on a project</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={projectId ?? ""} onValueChange={(id) => props.onProjectChange(id || null)}>
                <DropdownMenuRadioItem value="">Any project</DropdownMenuRadioItem>
                {projects.map((item) => (
                  <DropdownMenuRadioItem key={item.id} value={item.id}>
                    <span className="grid min-w-0">
                      <span className="truncate">{item.name}</span>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">{item.repository.owner}/{item.repository.name} · {item.default_branch}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {!projects.length && <p className="px-2 py-1.5 text-xs text-muted-foreground">{props.onOnboardProjects ? <>No projects yet — try <span className="font-mono">/onboard</span>.</> : "No projects yet — ask a Super admin to onboard one."}</p>}
              {props.onOnboardProjects && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={props.onOnboardProjects}><FolderPlus /> Onboard projects…</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {streaming ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" size="icon-sm" className="ml-auto rounded-full" onClick={props.onStop} aria-label="Stop the agent">
                  <Square className="fill-current" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Stop</TooltipContent>
            </Tooltip>
          ) : (
            <Button type="submit" size="icon-sm" className="ml-auto rounded-full" disabled={!canSend} aria-label="Send message">
              {sending || uploading ? <Spinner /> : <ArrowUp />}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
});

export function ComposerHint() {
  return (
    <p className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
      <span className="flex items-center gap-1"><Kbd>/</Kbd> commands</span>
      <span className="flex items-center gap-1"><Kbd>Enter</Kbd> send</span>
      <span className="flex items-center gap-1"><Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> new line</span>
      <span className="flex items-center gap-1"><Kbd>↑</Kbd> edit last</span>
      <span className="hidden items-center gap-1 sm:flex"><Check className="size-3" /> Fixes land on their own branch</span>
    </p>
  );
}
