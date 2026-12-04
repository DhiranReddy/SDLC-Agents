"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  CircleAlert,
  History,
  Mail,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { relativeTime } from "@/lib/format";
import { roleLabel, teamApi, type CreatedInvite, type Invite, type Member, type Role } from "@/lib/team-api";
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
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AuditLog } from "../../components/audit-log";
import { InviteForm, InviteLink } from "../../components/invite-form";
import { RoleSelect } from "../../components/role-select";
import { TimeAgo } from "../../components/time-ago";
import { TeamMemberships } from "../../components/team-memberships";
import { IconTile, Page, PageHeader, RoleBadge, StatusBadge } from "../../components/ui";
import { CreateTeamDialog, openCurrentTeam, UserAvatar, useWorkspace } from "../../components/workspace-shell";

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

function untilText(value: string): string {
  const days = Math.ceil((new Date(value).getTime() - Date.now()) / 86_400_000);
  return days <= 1 ? "expires within a day" : `expires in ${days} days`;
}

type Confirming = { kind: "toggle" | "remove"; member: Member } | null;

export default function TeamPage() {
  const { user, reloadUser } = useWorkspace();
  const isAdmin = user.permissions.manage_team && !user.org.is_personal;
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [createTeamOpen, setCreateTeamOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [tab, setTab] = useState("members");

  const load = useCallback(async () => {
    try {
      const [memberList, inviteList] = await Promise.all([
        teamApi.members(),
        isAdmin ? teamApi.invites() : Promise.resolve({ items: [] as Invite[] }),
      ]);
      setMembers(memberList.items);
      setInvites(inviteList.items);
      setError("");
    } catch (reason) {
      setError(errorText(reason));
    }
  }, [isAdmin]);

  useEffect(() => { void load(); }, [load]);

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    try {
      await work();
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setBusy("");
    }
  }

  const display = (member: Member) => member.name ?? member.email;

  function changeRole(member: Member, role: Role) {
    if (role === member.role) return;
    void run(`role-${member.id}`, async () => {
      const updated = await teamApi.updateMember(member.id, { role });
      setMembers((list) => list?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
      toast.success(`${display(member)} is now ${roleLabel(role)}.`);
    });
  }

  function toggleActive(member: Member) {
    void run(`active-${member.id}`, async () => {
      const updated = await teamApi.updateMember(member.id, { is_active: !member.is_active });
      setMembers((list) => list?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
      toast.success(updated.is_active ? `${display(member)} can use this team again.` : `${display(member)} was deactivated in this team.`);
    });
  }

  function removeMember(member: Member) {
    void run(`remove-${member.id}`, async () => {
      await teamApi.removeMember(member.id);
      setMembers((list) => list?.filter((item) => item.id !== member.id) ?? null);
      toast.success(`${display(member)} was removed from ${user.org.name}.`);
    });
  }

  const activeCount = members?.filter((member) => member.is_active).length ?? 0;

  return (
    <Page>
      <PageHeader
        eyebrow="Team"
        title={isAdmin ? <TeamName name={user.org.name} onRenamed={reloadUser} /> : user.org.name}
        description={user.org.is_personal
          ? "Your personal workspace is private. Create a team to invite others."
          : isAdmin
          ? "Invite teammates, manage their roles and review what happened in this team."
          : <>The people in this team. You&apos;re a <span className="font-medium text-foreground">{user.role_label}</span> — ask a Super admin to change roles or invite someone.</>}
        actions={
          <div className="flex flex-wrap gap-2">
            {user.permissions.create_team && (
              <Button variant={isAdmin ? "outline" : "default"} onClick={() => setCreateTeamOpen(true)}><Plus data-icon="inline-start" /> Create team</Button>
            )}
            {isAdmin && <Button onClick={() => setInviteOpen(true)}><UserPlus data-icon="inline-start" /> Invite member</Button>}
          </div>
        }
      />
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <TeamMemberships />

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        {isAdmin && (
          <TabsList aria-label="Team sections" className="h-9">
            <TabsTrigger value="members" className="px-3 text-foreground"><Users /> Members</TabsTrigger>
            <TabsTrigger value="audit" className="px-3 text-foreground"><History /> Audit log</TabsTrigger>
          </TabsList>
        )}

        <TabsContent value="members" className="flex flex-col gap-6">
          <Card className="gap-0 py-0">
            <CardHeader className="border-b py-4">
              <CardTitle className="flex items-center gap-2"><Users className="size-4 text-muted-foreground" aria-hidden="true" /> Members</CardTitle>
              <CardDescription>{members ? `${activeCount} active of ${members.length}` : "Loading…"}</CardDescription>
            </CardHeader>
            {members === null ? (
              <div className="flex flex-col gap-3 p-4">
                {[0, 1, 2].map((key) => <Skeleton key={key} className="h-10 w-full" />)}
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">Member</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead className="hidden sm:table-cell">Status</TableHead>
                    <TableHead className="hidden md:table-cell">Last sign-in</TableHead>
                    {isAdmin && <TableHead className="w-12 pr-4"><span className="sr-only">Actions</span></TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((member) => {
                    const isSelf = member.id === user.id;
                    return (
                      <TableRow key={member.id} className={member.is_active ? undefined : "opacity-60"}>
                        <TableCell className="pl-4">
                          <div className="flex min-w-0 items-center gap-3">
                            <UserAvatar user={member} className="size-8" />
                            <div className="min-w-0">
                              <p className="truncate font-medium">
                                {display(member)}
                                {isSelf && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          {isAdmin && !isSelf ? (
                            <RoleSelect
                              size="sm"
                              className="w-44"
                              value={member.role}
                              onChange={(role) => changeRole(member, role)}
                              disabled={Boolean(busy)}
                              busy={busy === `role-${member.id}`}
                              label={`Role for ${display(member)}`}
                            />
                          ) : (
                            user.org.is_personal ? <span>Admin user</span> : <RoleBadge role={member.role} />
                          )}
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          {member.is_active ? <StatusBadge tone="success">Active</StatusBadge> : <StatusBadge>Deactivated</StatusBadge>}
                        </TableCell>
                        <TableCell className="hidden md:table-cell"><TimeAgo value={member.last_login_at} /></TableCell>
                        {isAdmin && (
                          <TableCell className="pr-4 text-right">
                            {!isSelf && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon-sm" disabled={Boolean(busy)} aria-label={`More actions for ${display(member)}`}>
                                    {busy === `active-${member.id}` || busy === `remove-${member.id}` ? <Spinner /> : <MoreHorizontal />}
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {member.is_active ? (
                                    <DropdownMenuItem onSelect={() => setConfirming({ kind: "toggle", member })}><UserX /> Deactivate</DropdownMenuItem>
                                  ) : (
                                    <DropdownMenuItem onSelect={() => setConfirming({ kind: "toggle", member })}><UserCheck /> Reactivate</DropdownMenuItem>
                                  )}
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem variant="destructive" onSelect={() => setConfirming({ kind: "remove", member })}><UserMinus /> Remove from team</DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Card>

          {isAdmin && (
            <Card className="gap-0 py-0">
              <CardHeader className="border-b py-4">
                <CardTitle className="flex items-center gap-2"><Mail className="size-4 text-muted-foreground" aria-hidden="true" /> Pending invitations</CardTitle>
                <CardDescription>Links are valid for 7 days. Inviting the same address again replaces its link. Accepting adds this team to the person&apos;s existing teams.</CardDescription>
              </CardHeader>
              {invites.length === 0 ? (
                <p className="px-6 py-5 text-sm text-muted-foreground">No pending invitations.</p>
              ) : (
                <div className="divide-y">
                  {invites.map((invite) => (
                    <Item key={invite.id} className="rounded-none px-4 py-3">
                      <ItemMedia><IconTile icon={Mail} tone={invite.expired ? "neutral" : "info"} /></ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle className="max-w-full truncate">{invite.email}</ItemTitle>
                        <ItemDescription className="truncate">
                          {roleLabel(invite.role)} · invited {relativeTime(invite.created_at)}{invite.invited_by ? ` by ${invite.invited_by.name ?? invite.invited_by.email}` : ""} · {invite.expired ? "expired" : untilText(invite.expires_at)}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        {invite.expired && <StatusBadge tone="warning">Expired</StatusBadge>}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={Boolean(busy)}
                          onClick={() => void run(`revoke-${invite.id}`, async () => {
                            await teamApi.revokeInvite(invite.id);
                            setInvites((list) => list.filter((item) => item.id !== invite.id));
                            toast.success(`Invitation for ${invite.email} revoked.`);
                          })}
                        >
                          {busy === `revoke-${invite.id}` && <Spinner data-icon="inline-start" />}
                          Revoke
                        </Button>
                      </ItemActions>
                    </Item>
                  ))}
                </div>
              )}
            </Card>
          )}

          {isAdmin && (
            <Card className="gap-0 border-destructive/30 py-0">
              <CardHeader className="border-b border-destructive/20 py-4">
                <CardTitle className="flex items-center gap-2 text-destructive"><TriangleAlert className="size-4" aria-hidden="true" /> Danger zone</CardTitle>
                <CardDescription>Actions here can&apos;t be undone.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-medium">Delete {user.org.name}</p>
                  <p className="text-sm text-muted-foreground">Deletes the team&apos;s projects, chats, fix runs and notification channels. Members keep their accounts and other teams.</p>
                </div>
                <Button variant="destructive" className="shrink-0" onClick={() => setDeleteOpen(true)}><Trash2 data-icon="inline-start" /> Delete team</Button>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {isAdmin && (
          <TabsContent value="audit">
            <AuditLog active={tab === "audit"} members={members ?? []} />
          </TabsContent>
        )}
      </Tabs>

      <AlertDialog open={confirming !== null} onOpenChange={(open) => { if (!open) setConfirming(null); }}>
        <AlertDialogContent>
          {confirming?.kind === "remove" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove {display(confirming.member)} from {user.org.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  They lose access to this team&apos;s projects, chats and fix runs straight away. Their account and any other teams they belong to are not affected. You can invite them again later.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => removeMember(confirming.member)}>Remove from team</AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>{confirming?.member.is_active ? "Deactivate" : "Reactivate"} {confirming ? display(confirming.member) : ""}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {confirming?.member.is_active
                    ? "They can't use this team until reactivated. Their chats, runs and projects stay in the team."
                    : "They will be able to use this team again with their existing role."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant={confirming?.member.is_active ? "destructive" : "default"}
                  onClick={() => { if (confirming) toggleActive(confirming.member); }}
                >
                  {confirming?.member.is_active ? "Deactivate" : "Reactivate"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>

      {user.permissions.create_team && <CreateTeamDialog open={createTeamOpen} onOpenChange={setCreateTeamOpen} />}
      {isAdmin && <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} onInvited={load} />}
      {isAdmin && <DeleteTeamDialog open={deleteOpen} onOpenChange={setDeleteOpen} teamName={user.org.name} />}
    </Page>
  );
}

function TeamName({ name, onRenamed }: { name: string; onRenamed: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);

  async function save() {
    const clean = value.trim();
    if (clean === name) {
      setEditing(false);
      return;
    }
    if (clean.length < 2) {
      toast.error("Team names need at least 2 characters.");
      return;
    }
    setBusy(true);
    try {
      const renamed = await teamApi.renameTeam(clean);
      await onRenamed();
      toast.success(`Team renamed to ${renamed.name}.`);
      setEditing(false);
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <span className="inline-flex items-center gap-2">
        {name}
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={() => { setValue(name); setEditing(true); }} aria-label="Rename team">
          <Pencil />
        </Button>
      </span>
    );
  }

  return (
    <span className="flex flex-wrap items-center gap-2">
      <Input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setEditing(false);
          if (event.key === "Enter") {
            event.preventDefault();
            void save();
          }
        }}
        aria-label="Team name"
        className="h-9 w-72 max-w-full text-base font-semibold"
        minLength={2}
        maxLength={100}
        autoFocus
        required
      />
      <Button type="button" size="sm" disabled={busy || value.trim().length < 2} onClick={() => void save()}>
        {busy && <Spinner data-icon="inline-start" />} Save
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
    </span>
  );
}

function InviteDialog({ open, onOpenChange, onInvited }: { open: boolean; onOpenChange: (open: boolean) => void; onInvited: () => Promise<void> }) {
  const [created, setCreated] = useState<CreatedInvite | null>(null);

  useEffect(() => {
    if (open) setCreated(null);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{created ? "Share the invite link" : "Invite a teammate"}</DialogTitle>
          <DialogDescription>
            {created
              ? `The link works once, for ${created.email}, within 7 days. They join as ${roleLabel(created.role)} and keep any teams they already belong to.`
              : "They'll join this team with the role you choose after signing in with the invited email."}
          </DialogDescription>
        </DialogHeader>
        {created ? (
          <>
            <InviteLink invite={created} />
            <DialogFooter>
              <Button variant="outline" onClick={() => setCreated(null)}>Invite another</Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <InviteForm
            idPrefix="team-invite"
            onInvited={async (invite) => {
              setCreated(invite);
              await onInvited();
            }}
            actions={<Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DeleteTeamDialog({ open, onOpenChange, teamName }: { open: boolean; onOpenChange: (open: boolean) => void; teamName: string }) {
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matches = confirmName.trim() === teamName.trim();

  useEffect(() => {
    if (open) {
      setConfirmName("");
      setError("");
    }
  }, [open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!matches) return;
    setBusy(true);
    setError("");
    try {
      await teamApi.deleteTeam(confirmName.trim());
      toast.success(`${teamName} was deleted.`);
      openCurrentTeam();
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete {teamName}?</DialogTitle>
          <DialogDescription>
            This permanently deletes the team&apos;s projects, chats, fix runs and notification channels. Members keep their accounts, connections and other teams; you&apos;ll be moved to another of your teams.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)}>
          <FieldGroup>
            {error && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Field>
              <FieldLabel htmlFor="confirm-team-name">Type <span className="font-mono">{teamName}</span> to confirm</FieldLabel>
              <Input id="confirm-team-name" value={confirmName} onChange={(event) => setConfirmName(event.target.value)} autoComplete="off" autoFocus />
              <FieldDescription>Pull requests and branches already pushed to your repositories are not affected.</FieldDescription>
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={busy || !matches}>
                {busy && <Spinner data-icon="inline-start" />}
                {busy ? "Deleting…" : "Delete team"}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
