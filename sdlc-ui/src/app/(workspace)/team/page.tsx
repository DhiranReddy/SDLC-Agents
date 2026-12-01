"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Check,
  CircleAlert,
  Copy,
  History,
  Mail,
  MoreHorizontal,
  ShieldCheck,
  UserCheck,
  UserPlus,
  UserX,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { relativeTime } from "@/lib/format";
import {
  actionCategories,
  actionLabel,
  roleLabel,
  roles,
  teamApi,
  type AuditEntry,
  type Invite,
  type Member,
  type Role,
} from "@/lib/team-api";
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
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyBlock, IconTile, Page, PageHeader, StatusBadge } from "../../components/ui";
import { UserAvatar, useWorkspace } from "../../components/workspace-shell";

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
const ALL_ACTIONS = "all";

function untilText(value: string): string {
  const days = Math.ceil((new Date(value).getTime() - Date.now()) / 86_400_000);
  return days <= 1 ? "expires within a day" : `expires in ${days} days`;
}

function TimeAgo({ value, fallback = "Never" }: { value: string | null; fallback?: string }) {
  if (!value) return <span className="text-muted-foreground">{fallback}</span>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={value} className="whitespace-nowrap text-muted-foreground tabular-nums">{relativeTime(value)}</time>
      </TooltipTrigger>
      <TooltipContent>{new Date(value).toLocaleString()}</TooltipContent>
    </Tooltip>
  );
}

function auditDetail(entry: AuditEntry): string {
  const detail = entry.detail;
  const text = (key: string) => (typeof detail[key] === "string" || typeof detail[key] === "number" ? String(detail[key]) : null);
  const parts: string[] = [];
  if (text("email")) parts.push(text("email")!);
  if (entry.action === "team.member_role_change") parts.push(`${roleLabel(text("from") ?? "")} → ${roleLabel(text("to") ?? "")}`);
  else if (entry.action === "usage.budget_update") {
    const format = (value: unknown) => (typeof value === "number" ? `${value.toLocaleString()} tokens` : "no limit");
    parts.push(`${format(detail.from)} → ${format(detail.to)}`);
  } else if (text("role")) parts.push(roleLabel(text("role")!));
  for (const key of ["method", "provider", "repository", "ticket", "kind", "pr_url"]) if (text(key)) parts.push(text(key)!);
  return parts.join(" · ");
}

export default function TeamPage() {
  const { user } = useWorkspace();
  const isAdmin = user.role === "org_admin";
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [confirming, setConfirming] = useState<Member | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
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

  function changeRole(member: Member, role: Role) {
    if (role === member.role) return;
    void run(`role-${member.id}`, async () => {
      const updated = await teamApi.updateMember(member.id, { role });
      setMembers((list) => list?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
      toast.success(`${member.name ?? member.email} is now ${roleLabel(role).toLowerCase()}.`);
    });
  }

  function toggleActive(member: Member) {
    void run(`active-${member.id}`, async () => {
      const updated = await teamApi.updateMember(member.id, { is_active: !member.is_active });
      setMembers((list) => list?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
      toast.success(updated.is_active ? `${member.name ?? member.email} can sign in again.` : `${member.name ?? member.email} was deactivated and signed out.`);
    });
  }

  const activeCount = members?.filter((member) => member.is_active).length ?? 0;

  return (
    <Page>
      <PageHeader
        eyebrow="Workspace"
        title="Team"
        description={isAdmin ? "Invite teammates, manage their roles and review what happened in your workspace." : "The people in your workspace. Ask an org admin to change roles or invite someone."}
        actions={isAdmin && <Button onClick={() => setInviteOpen(true)}><UserPlus data-icon="inline-start" /> Invite member</Button>}
      />
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        {isAdmin && (
          <TabsList aria-label="Team sections" className="h-9">
            <TabsTrigger value="members" className="px-3"><Users /> Members</TabsTrigger>
            <TabsTrigger value="audit" className="px-3"><History /> Audit log</TabsTrigger>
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
                    <TableHead className="hidden md:table-cell">Last active</TableHead>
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
                                {member.name ?? member.email}
                                {isSelf && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          {isAdmin && !isSelf ? (
                            <Select value={member.role} onValueChange={(value) => changeRole(member, value as Role)} disabled={Boolean(busy)}>
                              <SelectTrigger size="sm" className="w-36" aria-label={`Role for ${member.name ?? member.email}`}>
                                {busy === `role-${member.id}` ? <Spinner /> : null}
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {roles.map((role) => <SelectItem key={role.id} value={role.id}>{role.label}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          ) : (
                            <StatusBadge tone={member.role === "org_admin" ? "brand" : "neutral"} icon={member.role === "org_admin" ? ShieldCheck : undefined}>{roleLabel(member.role)}</StatusBadge>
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
                                  <Button variant="ghost" size="icon-sm" disabled={Boolean(busy)} aria-label={`More actions for ${member.name ?? member.email}`}>
                                    {busy === `active-${member.id}` ? <Spinner /> : <MoreHorizontal />}
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {member.is_active ? (
                                    <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(member)}><UserX /> Deactivate</DropdownMenuItem>
                                  ) : (
                                    <DropdownMenuItem onSelect={() => setConfirming(member)}><UserCheck /> Reactivate</DropdownMenuItem>
                                  )}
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
                <CardDescription>Links are valid for 7 days. Inviting the same address again replaces its link.</CardDescription>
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
        </TabsContent>

        {isAdmin && (
          <TabsContent value="audit">
            <AuditLog active={tab === "audit"} />
          </TabsContent>
        )}
      </Tabs>

      <AlertDialog open={confirming !== null} onOpenChange={(open) => { if (!open) setConfirming(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirming?.is_active ? "Deactivate" : "Reactivate"} {confirming?.name ?? confirming?.email}?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirming?.is_active
                ? "They will be signed out of every device straight away and can't sign in until reactivated. Their chats, runs and projects stay in the workspace."
                : "They will be able to sign in to this workspace again with their existing role."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={confirming?.is_active ? "destructive" : "default"}
              onClick={() => { if (confirming) toggleActive(confirming); }}
            >
              {confirming?.is_active ? "Deactivate" : "Reactivate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {isAdmin && <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} onInvited={load} />}
    </Page>
  );
}

function InviteDialog({ open, onOpenChange, onInvited }: { open: boolean; onOpenChange: (open: boolean) => void; onInvited: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("developer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setEmail("");
      setRole("developer");
      setError("");
      setLink("");
      setCopied(false);
    }
  }, [open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const invite = await teamApi.invite({ email: email.trim(), role });
      setLink(invite.invite_url);
      toast.success(`Invitation created for ${invite.email}.`);
      await onInvited();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Invite link copied.");
    } catch {
      toast.error("Couldn't copy automatically; select the link and copy it.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{link ? "Share the invite link" : "Invite a teammate"}</DialogTitle>
          <DialogDescription>
            {link
              ? `Send this link to ${email.trim()}. It works once, for that email address, within 7 days.`
              : "They'll join this workspace with the role you choose after signing in with the invited email."}
          </DialogDescription>
        </DialogHeader>
        {link ? (
          <>
            <InputGroup>
              <InputGroupInput readOnly value={link} aria-label="Invite link" onFocus={(event) => event.currentTarget.select()} className="font-mono text-xs" />
              <InputGroupAddon align="inline-end">
                <InputGroupButton onClick={() => void copy()} aria-label="Copy invite link">
                  {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setLink(""); setEmail(""); setCopied(false); }}>Invite another</Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={(event) => void submit(event)}>
            <FieldGroup>
              {error && (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <Field>
                <FieldLabel htmlFor="invite-email">Email</FieldLabel>
                <Input id="invite-email" type="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="teammate@company.com" required autoFocus />
              </Field>
              <Field>
                <FieldLabel htmlFor="invite-role">Role</FieldLabel>
                <Select value={role} onValueChange={(value) => setRole(value as Role)}>
                  <SelectTrigger id="invite-role" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {roles.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                <FieldDescription>{roles.find((item) => item.id === role)?.description}</FieldDescription>
              </Field>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button type="submit" disabled={busy || !email.trim()}>
                  {busy && <Spinner data-icon="inline-start" />}
                  {busy ? "Creating…" : "Create invite"}
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AuditLog({ active }: { active: boolean }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [filter, setFilter] = useState(ALL_ACTIONS);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!active) return;
    let current = true;
    setEntries(null);
    teamApi.audit({ limit: 25, action: filter === ALL_ACTIONS ? null : filter })
      .then((page) => {
        if (!current) return;
        setEntries(page.items);
        setNext(page.next_before);
        setError("");
      })
      .catch((reason: unknown) => { if (current) setError(errorText(reason)); });
    return () => { current = false; };
  }, [active, filter]);

  async function loadMore() {
    if (!next) return;
    setLoadingMore(true);
    try {
      const page = await teamApi.audit({ limit: 25, before: next, action: filter === ALL_ACTIONS ? null : filter });
      setEntries((list) => [...(list ?? []), ...page.items]);
      setNext(page.next_before);
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 border-b py-4">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2"><History className="size-4 text-muted-foreground" aria-hidden="true" /> Audit log</CardTitle>
          <CardDescription>Security-relevant changes in this workspace, newest first.</CardDescription>
        </div>
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger size="sm" className="w-48" aria-label="Filter by action"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_ACTIONS}>All activity</SelectItem>
            {actionCategories.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="p-0">
        {error ? (
          <p className="px-6 py-5 text-sm text-destructive" role="alert">{error}</p>
        ) : entries === null ? (
          <div className="flex flex-col gap-3 p-4">{[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-10 w-full" />)}</div>
        ) : entries.length === 0 ? (
          <EmptyBlock icon={History} title="No activity yet" className="m-4">Changes to members, invitations, projects and budgets show up here.</EmptyBlock>
        ) : (
          <>
            <ul className="divide-y">
              {entries.map((entry) => {
                const detail = auditDetail(entry);
                return (
                  <li key={entry.id} className="flex items-start gap-3 px-4 py-3">
                    <UserAvatar user={{ name: entry.actor_name, email: entry.actor, picture_url: entry.actor_picture_url }} className="mt-0.5 size-8" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">
                        <span className="font-medium">{entry.actor_name ?? entry.actor}</span>{" "}
                        <span className="text-muted-foreground">{actionLabel(entry.action).replace(/^./, (first) => first.toLowerCase())}</span>
                      </p>
                      {detail && <p className="truncate text-xs text-muted-foreground">{detail}</p>}
                    </div>
                    <span className="shrink-0 pt-0.5 text-xs"><TimeAgo value={entry.created_at} /></span>
                  </li>
                );
              })}
            </ul>
            {next && (
              <div className="border-t p-3 text-center">
                <Button variant="ghost" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                  {loadingMore && <Spinner data-icon="inline-start" />}
                  {loadingMore ? "Loading…" : "Load more"}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
