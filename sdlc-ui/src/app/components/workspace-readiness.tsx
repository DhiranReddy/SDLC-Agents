"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Bell, Box, CircleAlert, Cpu, FolderGit2, RefreshCw } from "lucide-react";
import { api, type NotificationChannel, type WorkspaceReadiness as Readiness } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { IconTile, StatusBadge } from "./ui";
import { useWorkspace } from "./workspace-shell";

export function WorkspaceReadiness() {
  const { projects, workspaceReady } = useWorkspace();
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [runtime, destinations] = await Promise.all([api.workspaceReadiness(), api.channels()]);
      setReadiness(runtime);
      setChannels(destinations.items);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setReadiness(null);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const tested = channels.filter((channel) => channel.is_enabled && channel.last_tested_at && !channel.last_error).length;
  const enabled = channels.filter((channel) => channel.is_enabled).length;
  const needsAttention = channels.some((channel) => channel.is_enabled && channel.last_error);
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle>Workspace readiness</CardTitle>
            <CardDescription>Admin setup checks, not a deployment certification. No model calls, container runs or remote writes.</CardDescription>
          </div>
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void load()}><RefreshCw className={loading ? "animate-spin" : ""} /> {loading ? "Checking..." : "Refresh checks"}</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4" aria-busy={loading}>
        {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error} Use Refresh checks to retry. No successful check is assumed.</AlertDescription></Alert>}
        {loading && !readiness ? <div role="status" aria-label="Checking workspace readiness" className="grid gap-3 sm:grid-cols-2">{[0, 1, 2, 3].map((item) => <Skeleton key={item} className="h-28" />)}</div> : readiness && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><IconTile icon={Box} /><StatusBadge tone={readiness.sandbox.state === "reachable" ? "success" : "warning"}>{readiness.sandbox.state === "reachable" ? "API host reachable" : "Needs setup"}</StatusBadge></div>
                <h3 className="text-sm font-medium">Sandbox</h3><p className="text-xs text-muted-foreground">{readiness.sandbox.detail}</p>
                <Link className="text-xs underline underline-offset-4" href="/recovery">Open worker recovery</Link>
              </div>
              <div className="min-w-0 space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><IconTile icon={Cpu} /><StatusBadge tone={readiness.model.state === "configured" ? "info" : "warning"}>{readiness.model.state === "configured" ? "Configured, not verified" : "Needs setup"}</StatusBadge></div>
                <h3 className="text-sm font-medium">Default fix model</h3><p className="text-xs text-muted-foreground">{readiness.model.detail}</p>
                <Link className="text-xs underline underline-offset-4" href="/chat">Review model selection</Link>
              </div>
              <div className="min-w-0 space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><IconTile icon={FolderGit2} /><StatusBadge tone={workspaceReady && projects.length ? "info" : "neutral"}>{!workspaceReady ? "Loading" : projects.length ? "Projects saved" : "No projects"}</StatusBadge></div>
                <h3 className="text-sm font-medium">Repositories</h3><p className="text-xs text-muted-foreground">{workspaceReady ? `${projects.length} onboarded project${projects.length === 1 ? "" : "s"}. Saved configuration does not verify current repository permissions.` : "Waiting for project configuration."}</p>
                <Link className="text-xs underline underline-offset-4" href="/projects">Manage projects</Link>
              </div>
              <div className="min-w-0 space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><IconTile icon={Bell} /><StatusBadge tone={needsAttention ? "warning" : tested ? "info" : "neutral"}>{needsAttention ? "Needs attention" : tested ? "Test recorded" : enabled ? "Not tested" : "Optional setup"}</StatusBadge></div>
                <h3 className="text-sm font-medium">Notifications</h3><p className="text-xs text-muted-foreground">{enabled} enabled destination{enabled === 1 ? "" : "s"}; {tested} with a successful test and no recorded delivery error. This does not guarantee future delivery.</p>
                <Link className="text-xs underline underline-offset-4" href="/integrations">Set up or test destinations</Link>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Last checked {new Date(readiness.checked_at).toLocaleString()}. Model access, worker-host execution and end-to-end delivery still need your staging dry run.</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
