"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowRight, CircleAlert, Mail, RefreshCw, UserRound, Users } from "lucide-react";
import { toast } from "sonner";
import { roleLabel, teamApi, type IncomingInvite } from "@/lib/team-api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Input } from "@/components/ui/input";
import { RoleBadge, StatusBadge } from "./ui";
import { openCurrentTeam, useWorkspace } from "./workspace-shell";

const errorText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function TeamMemberships() {
  const { user } = useWorkspace();
  const [invites, setInvites] = useState<IncomingInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [search, setSearch] = useState("");
  const visibleTeams = user.teams.filter((team) => team.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => Number(b.id === user.org.id) - Number(a.id === user.org.id) || a.name.localeCompare(b.name));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await teamApi.myInvites();
      setInvites(result.items);
      setError("");
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function respond(invite: IncomingInvite, action: "accept" | "decline") {
    setBusy(`${action}-${invite.id}`);
    setError("");
    try {
      if (action === "accept") {
        const joined = await teamApi.acceptMyInvite(invite.id);
        toast.success(`Joined ${joined.org_name} as ${roleLabel(joined.role)}.`);
        openCurrentTeam("/team");
      } else {
        await teamApi.declineMyInvite(invite.id);
        setInvites((items) => items.filter((item) => item.id !== invite.id));
        toast.success(`Declined the invitation to ${invite.org_name}.`);
        setBusy("");
      }
    } catch (reason) {
      setError(errorText(reason));
      setBusy("");
    }
  }

  async function switchTeam(id: string, name: string) {
    setBusy(`switch-${id}`);
    setError("");
    try {
      await teamApi.switchTeam(id);
      toast.success(`Switched to ${name}.`);
      openCurrentTeam("/team");
    } catch (reason) {
      setError(errorText(reason));
      setBusy("");
    }
  }

  return (
    <div id="your-teams" className="flex flex-col gap-6">
      <Card aria-labelledby="your-teams-title">
        <CardHeader>
          <CardTitle id="your-teams-title" className="flex items-center gap-2"><Users className="size-4 text-muted-foreground" aria-hidden="true" /> Your workspaces</CardTitle>
          <CardDescription>Switch between personal and shared workspaces. Projects, runs and permissions follow your selection; other memberships are kept.</CardDescription>
          <Input className="mt-3" type="search" aria-label="Search workspaces" placeholder="Search workspaces..." value={search} onChange={(event) => setSearch(event.target.value)} />
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2" aria-live="polite">
          {!visibleTeams.length && <p className="py-3 text-sm text-muted-foreground">No workspaces match your search.</p>}
          {visibleTeams.map((team) => <div key={team.id} className={`flex min-w-0 flex-col gap-3 rounded-xl border p-4 ${team.id === user.org.id ? "border-primary/30 bg-secondary/50" : ""}`}>
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-background">{team.is_personal ? <UserRound className="size-4" /> : <Users className="size-4" />}</span>
              <div className="min-w-0 space-y-1"><h3 className="break-words font-medium">{team.name}</h3><p className="text-xs text-muted-foreground">{team.is_personal ? "Personal workspace" : `Team workspace · ${roleLabel(team.role)}`}</p></div>
            </div>
            <p className="text-xs text-muted-foreground">{team.project_count} project{team.project_count === 1 ? "" : "s"} · {team.member_count} member{team.member_count === 1 ? "" : "s"}</p>
            <div className="mt-auto">
              {team.id === user.org.id ? <StatusBadge tone="success">Current workspace</StatusBadge> : <Button className="w-full" variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void switchTeam(team.id, team.name)} aria-label={`Switch to ${team.name}`}>
                {busy === `switch-${team.id}` ? <Spinner /> : <ArrowRight />} {busy === `switch-${team.id}` ? "Switching..." : "Switch workspace"}
              </Button>}
            </div>
          </div>)}
        </CardContent>
      </Card>

      <Card className="gap-0 py-0" aria-labelledby="your-invitations-title">
        <CardHeader className="border-b py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle id="your-invitations-title" className="flex items-center gap-2"><Mail className="size-4 text-muted-foreground" aria-hidden="true" /> Invitations for you</CardTitle>
            <Button variant="ghost" size="sm" disabled={loading || Boolean(busy)} onClick={() => void load()} aria-label="Refresh invitations">
              <RefreshCw /> Refresh
            </Button>
          </div>
          <CardDescription>Invitations sent to {user.email}. Accept to join and switch to that team, or decline to dismiss. Your existing teams are kept.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {error && <div className="p-4"><Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert></div>}
          {loading ? (
            <div className="flex flex-col gap-3 p-4" role="status" aria-label="Loading invitations">
              <Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" />
            </div>
          ) : (
            <div className="divide-y" aria-live="polite">
              {!error && invites.length === 0 && <p className="px-6 py-5 text-sm text-muted-foreground">No pending invitations for you.</p>}
              {invites.map((invite) => (
                <Item key={invite.id} className="rounded-none px-4 py-3">
                  <ItemContent>
                    <ItemTitle>{invite.org_name} <RoleBadge role={invite.role} /></ItemTitle>
                    <ItemDescription>
                      Invited by {invite.invited_by?.name ?? invite.invited_by?.email ?? "a team admin"}.
                      {" "}Expires <time dateTime={invite.expires_at}>{new Date(invite.expires_at).toLocaleDateString()}</time>.
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void respond(invite, "decline")} aria-label={`Decline invitation to ${invite.org_name}`}>
                      {busy === `decline-${invite.id}` && <Spinner />} Decline
                    </Button>
                    <Button size="sm" disabled={Boolean(busy)} onClick={() => void respond(invite, "accept")} aria-label={`Accept invitation to ${invite.org_name}`}>
                      {busy === `accept-${invite.id}` && <Spinner />} Accept
                    </Button>
                  </ItemActions>
                </Item>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
