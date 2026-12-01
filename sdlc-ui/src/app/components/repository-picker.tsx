"use client";

import { useMemo, useState } from "react";
import { Archive, Check, ExternalLink, GitBranch, Globe, Lock, RefreshCw, Search, TriangleAlert } from "lucide-react";
import type { AccessibleRepository } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type Visibility = "all" | "public" | "private";

const ALL_OWNERS = "__all__";

/** Searchable, filterable multi-select list of the repositories a connected account can access. */
export function RepositoryPicker({
  repositories,
  loading,
  error,
  selectedUrls,
  unavailable = {},
  manageAccessUrl,
  truncated,
  onToggle,
  onRefresh,
  onReconnect,
}: {
  repositories: AccessibleRepository[];
  loading: boolean;
  error: string;
  selectedUrls: string[];
  /** Repositories that can't be picked, keyed by URL, with the reason shown as a badge (e.g. already onboarded). */
  unavailable?: Record<string, string>;
  manageAccessUrl: string | null;
  truncated: boolean;
  onToggle: (repository: AccessibleRepository) => void;
  onRefresh: () => void;
  onReconnect?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [visibility, setVisibility] = useState<Visibility>("all");
  const [owner, setOwner] = useState("");

  const owners = useMemo(
    () => [...new Set(repositories.map((repo) => repo.organization).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b)),
    [repositories],
  );
  const counts = useMemo(() => ({
    all: repositories.length,
    public: repositories.filter((repo) => !repo.private).length,
    private: repositories.filter((repo) => repo.private).length,
  }), [repositories]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return repositories.filter((repo) =>
      (visibility === "all" || (visibility === "private") === repo.private)
      && (!owner || repo.organization === owner)
      && (!needle || repo.full_name.toLowerCase().includes(needle) || (repo.description ?? "").toLowerCase().includes(needle)));
  }, [repositories, query, visibility, owner]);

  if (loading) {
    return (
      <div className="overflow-hidden rounded-xl border bg-card" aria-busy="true" aria-label="Loading repositories">
        <div className="flex gap-2 border-b p-3">
          <Skeleton className="h-8 flex-1" />
          <Skeleton className="size-8" />
        </div>
        <div className="divide-y">
          {[0, 1, 2, 3].map((item) => (
            <div className="flex items-center gap-3 px-3.5 py-3" key={item}>
              <Skeleton className="size-8 rounded-lg" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-3 w-3/5" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col gap-4 rounded-xl border border-destructive/25 bg-danger-soft/60 p-4 sm:flex-row sm:items-center" role="alert">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-danger-soft text-destructive">
          <TriangleAlert className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">We couldn&apos;t load your repositories</p>
          <p className="mt-0.5 text-sm break-words text-muted-foreground">{error}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          {onReconnect && <Button type="button" size="sm" onClick={onReconnect}>Reconnect</Button>}
          <Button type="button" size="sm" variant="outline" onClick={onRefresh}><RefreshCw /> Try again</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-col gap-3 border-b p-3">
        <div className="flex gap-2">
          <InputGroup className="flex-1">
            <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
            <InputGroupInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${repositories.length} repositories…`} aria-label="Search repositories" />
          </InputGroup>
          {owners.length > 1 && (
            <Select value={owner || ALL_OWNERS} onValueChange={(value) => setOwner(value === ALL_OWNERS ? "" : value)}>
              <SelectTrigger className="w-36 sm:w-44" aria-label="Filter by owner">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_OWNERS}>All owners</SelectItem>
                {owners.map((item) => <SelectItem value={item} key={item}>{item}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="outline" size="icon" onClick={onRefresh} aria-label="Refresh repository list"><RefreshCw /></Button>
            </TooltipTrigger>
            <TooltipContent>Refresh repository list</TooltipContent>
          </Tooltip>
        </div>
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          spacing={0}
          value={visibility}
          onValueChange={(value) => { if (value) setVisibility(value as Visibility); }}
          aria-label="Repository visibility"
        >
          {(["all", "public", "private"] as const).map((item) => (
            <ToggleGroupItem value={item} key={item} className="gap-1.5 px-2.5 text-xs">
              {item === "private" && <Lock className="size-3" aria-hidden="true" />}
              {item === "public" && <Globe className="size-3" aria-hidden="true" />}
              {item === "all" ? "All" : item === "public" ? "Public" : "Private"}
              <span className="text-muted-foreground tabular-nums">{counts[item]}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <ScrollArea className="h-[320px]">
        <div className="flex flex-col p-1.5" role="listbox" aria-label="Repositories" aria-multiselectable="true">
          {visible.length === 0 ? (
            <div className="flex h-[300px] flex-col items-center justify-center gap-2 px-6 text-center">
              <Search className="size-5 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">
                {repositories.length === 0 ? "No repositories were returned. Check account access or refresh the list." : "No repositories match your filters."}
              </p>
            </div>
          ) : visible.map((repo) => {
            const selected = selectedUrls.includes(repo.url);
            const blocked = unavailable[repo.url];
            return (
              <button
                type="button"
                role="option"
                aria-selected={selected}
                disabled={repo.archived || Boolean(blocked)}
                className={cn(
                  "group flex w-full items-start gap-3 rounded-lg border border-transparent px-2.5 py-2.5 text-left transition-colors outline-none",
                  "hover:bg-muted/70 focus-visible:ring-3 focus-visible:ring-ring/50",
                  "disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:bg-transparent",
                  selected && "border-border bg-muted hover:bg-muted",
                )}
                onClick={() => onToggle(repo)}
                key={repo.url}
                title={repo.archived ? "Archived repositories are read-only" : blocked ? `${repo.full_name} · ${blocked}` : repo.full_name}
              >
                <span
                  className={cn(
                    "mt-2 grid size-4 shrink-0 place-items-center rounded-[4px] border transition-colors",
                    selected ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card group-hover:border-foreground/40",
                    blocked && "border-success/40 bg-success-soft text-success",
                  )}
                  aria-hidden="true"
                >
                  {(selected || blocked) && <Check className="size-3" />}
                </span>
                <span
                  className={cn(
                    "mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border",
                    repo.private ? "bg-warning-soft text-warning" : "bg-card text-muted-foreground",
                  )}
                >
                  {repo.private ? <Lock className="size-3.5" aria-hidden="true" /> : <Globe className="size-3.5" aria-hidden="true" />}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate text-sm font-medium text-foreground">
                    {repo.organization && <span className="font-normal text-muted-foreground">{repo.organization}/</span>}
                    {repo.full_name.split("/").at(-1)}
                  </span>
                  {repo.description && <span className="line-clamp-1 text-xs text-muted-foreground">{repo.description}</span>}
                  <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                    <Badge variant="outline" className="h-4.5 px-1.5 text-[10px]">{repo.private ? "Private" : "Public"}</Badge>
                    {repo.archived && <Badge variant="secondary" className="h-4.5 px-1.5 text-[10px]"><Archive /> Archived</Badge>}
                    {blocked && <Badge className="h-4.5 bg-success-soft px-1.5 text-[10px] text-success">{blocked}</Badge>}
                    {repo.can_push === false && !repo.archived && <Badge className="h-4.5 bg-warning-soft px-1.5 text-[10px] text-warning">Read-only access</Badge>}
                    {repo.language && <span>{repo.language}</span>}
                    {repo.default_branch && (
                      <span className="inline-flex items-center gap-1 font-mono text-[11px]"><GitBranch className="size-3" aria-hidden="true" />{repo.default_branch}</span>
                    )}
                    {repo.updated_at && <span>Updated {relativeTime(repo.updated_at)}</span>}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </ScrollArea>

      <div className="flex flex-col gap-1.5 border-t bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <span className="tabular-nums">
          {selectedUrls.length > 0 && <span className="font-medium text-foreground">{selectedUrls.length} selected · </span>}
          {truncated ? "Showing up to 1,000 repositories. Search covers only this list; use a URL for older ones." : `${visible.length} of ${repositories.length} shown`}
        </span>
        {manageAccessUrl && (
          <a href={manageAccessUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline">
            Missing an organization&apos;s repositories? Grant access <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        )}
      </div>
    </div>
  );
}
