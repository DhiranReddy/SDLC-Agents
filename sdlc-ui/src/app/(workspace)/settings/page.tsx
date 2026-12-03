"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ArrowUpRight, BellRing, Building2, Cable, CircleAlert, KeyRound, LogOut, MailWarning, ShieldCheck, UserRound } from "lucide-react";
import { toast } from "sonner";
import { api, type NotificationEvent, type SignInMethod } from "@/lib/api";
import { accountApi, isEmailVerified, passwordProblem } from "@/lib/account-api";
import { providerName, relativeTime } from "@/lib/format";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { GitHubMark, GoogleMark } from "../../components/brand-marks";
import { PasswordInput, PasswordStrength } from "../../components/password-input";
import { IconTile, Page, PageHeader, RoleBadge, StatusBadge } from "../../components/ui";
import { UserAvatar, useWorkspace } from "../../components/workspace-shell";

const methods: Array<{ id: SignInMethod; label: string; icon: ReactNode }> = [
  { id: "github", label: "GitHub", icon: <GitHubMark width={16} height={16} /> },
  { id: "google", label: "Google", icon: <GoogleMark width={16} height={16} /> },
  { id: "password", label: "Email and password", icon: <KeyRound className="size-4" aria-hidden="true" /> },
];

const notificationLabels: Record<NotificationEvent, string> = {
  fix_started: "Fix run started",
  input_needed: "Agent needs my input",
  fix_prepared: "Fix prepared for review",
  fix_ready: "Fix ready",
  fix_failed: "Fix failed",
  pr_raised: "Pull request raised",
  pr_merged: "Pull request merged",
  pr_closed: "Pull request closed",
  review_approved: "Changes approved",
  review_changes_requested: "Changes requested",
};

function SectionHeader({ icon: Icon, title, description, action }: { icon: LucideIcon; title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <CardHeader>
      <CardTitle className="flex items-center gap-2"><Icon className="size-4 text-muted-foreground" aria-hidden="true" /> {title}</CardTitle>
      {description && <CardDescription className="text-pretty">{description}</CardDescription>}
      {action && <CardAction>{action}</CardAction>}
    </CardHeader>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const { user } = useWorkspace();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "one" | "all">("");
  const [passwordSet, setPasswordSet] = useState(false);
  const [passwordDialog, setPasswordDialog] = useState(false);
  const [resending, setResending] = useState(false);

  async function signOut(everywhere: boolean) {
    setBusy(everywhere ? "all" : "one");
    try {
      if (everywhere) await api.logoutAll();
      await api.logout();
      router.replace("/login");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy("");
    }
  }

  const passwordOnly = user.sign_in_methods.length === 1 && user.sign_in_methods[0] === "password";
  const hasPassword = passwordSet || user.sign_in_methods.includes("password");
  const verified = isEmailVerified(user);

  async function resendVerification() {
    setResending(true);
    try {
      await accountApi.resendVerification();
      toast.success(`Verification link sent to ${user.email}`);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setResending(false);
    }
  }

  return (
    <Page narrow>
      <PageHeader eyebrow="Your account" title="Settings" description="Your profile, how you sign in, and session security." />
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <SectionHeader icon={UserRound} title="Profile" />
        <CardContent className="flex flex-col gap-5">
          <div className="flex items-center gap-4">
            <UserAvatar user={user} className="size-14 text-base" />
            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold tracking-tight">{user.name ?? user.email}</h2>
              <p className="truncate text-sm text-muted-foreground">{user.email}</p>
            </div>
          </div>
          <Separator />
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <div className="space-y-1">
              <dt className="flex items-center gap-1.5 text-muted-foreground"><Building2 className="size-3.5" aria-hidden="true" /> Current team</dt>
              <dd className="truncate font-medium">{user.org.name}{user.teams.length > 1 && <span className="font-normal text-muted-foreground"> · {user.teams.length} teams</span>}</dd>
            </div>
            <div className="space-y-1">
              <dt className="flex items-center gap-1.5 text-muted-foreground"><ShieldCheck className="size-3.5" aria-hidden="true" /> Role</dt>
              <dd>{user.org.is_personal ? "Admin user" : <RoleBadge role={user.role} />}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <SectionHeader
          icon={KeyRound}
          title="Sign-in methods"
          description={passwordOnly && !verified
            ? "You sign in with email and password. Verify your email address so that signing in with Google or GitHub using it links to this account instead of creating a separate one."
            : `Each enabled method signs you in to this account. Google and GitHub sign-ins that verify ${user.email} are linked automatically.`}
        />
        <CardContent>
          <ItemGroup className="gap-2">
            {methods.map((method) => {
              const enabled = method.id === "password" ? hasPassword : user.sign_in_methods.includes(method.id);
              const isPassword = method.id === "password";
              return (
                <Item key={method.id} variant="outline" size="sm">
                  <ItemMedia><IconTile tone={enabled ? "brand" : "neutral"} className="size-8">{method.icon}</IconTile></ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{method.label}</ItemTitle>
                    {isPassword && enabled && !verified && (
                      <ItemDescription className="flex flex-wrap items-center gap-x-1.5">
                        <MailWarning className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
                        <span>Email not verified</span>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none disabled:opacity-60"
                          disabled={resending}
                          onClick={() => void resendVerification()}
                        >
                          {resending ? "Sending…" : "Resend link"}
                        </button>
                      </ItemDescription>
                    )}
                  </ItemContent>
                  <ItemActions>
                    {isPassword && (
                      <Button variant="outline" size="sm" onClick={() => setPasswordDialog(true)}>
                        {hasPassword ? "Change password" : "Set password"}
                      </Button>
                    )}
                    {enabled ? <StatusBadge tone="success">Enabled</StatusBadge> : <StatusBadge>Not set up</StatusBadge>}
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
        </CardContent>
      </Card>
      <PasswordDialog
        open={passwordDialog}
        onOpenChange={setPasswordDialog}
        hasPassword={hasPassword}
        onDone={() => {
          setPasswordSet(true);
          setPasswordDialog(false);
        }}
      />

      <Card>
        <SectionHeader
          icon={Cable}
          title="Connected accounts"
          action={<Button asChild variant="ghost" size="sm"><Link href="/integrations">Manage <ArrowUpRight data-icon="inline-end" /></Link></Button>}
        />
        <CardContent>
          {user.connections.length === 0 ? <p className="text-sm text-muted-foreground">No tools connected yet.</p> : (
            <ItemGroup className="gap-2">
              {user.connections.map((connection) => (
                <Item key={connection.provider} variant="outline" size="sm">
                  <ItemMedia>
                    <IconTile tone="brand" className="size-8">
                      {connection.provider === "github" ? <GitHubMark width={16} height={16} /> : <Cable className="size-4" aria-hidden="true" />}
                    </IconTile>
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{providerName[connection.provider] ?? connection.provider}</ItemTitle>
                    <ItemDescription className="truncate">{connection.account_name ?? "Connected"} · connected {relativeTime(connection.connected_at)}</ItemDescription>
                  </ItemContent>
                  <ItemActions><StatusBadge tone="success">Connected</StatusBadge></ItemActions>
                </Item>
              ))}
            </ItemGroup>
          )}
        </CardContent>
      </Card>

      <NotificationPreferences />

      <Card>
        <SectionHeader
          icon={ShieldCheck}
          title="Sessions"
          description="Signing out keeps your projects and integrations connected. Sign out everywhere if you used a shared or lost device."
        />
        <CardContent className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={Boolean(busy)} onClick={() => void signOut(false)}>
            {busy === "one" ? <Spinner data-icon="inline-start" /> : <LogOut data-icon="inline-start" />}
            {busy === "one" ? "Signing out…" : "Sign out"}
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive" disabled={Boolean(busy)}>
                {busy === "all" && <Spinner data-icon="inline-start" />}
                {busy === "all" ? "Signing out…" : "Sign out of all devices"}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Sign out of all devices?</AlertDialogTitle>
                <AlertDialogDescription>Every active session for {user.email}, including this one, will be signed out. Your projects and integrations stay connected.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => void signOut(true)}>Sign out everywhere</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </CardContent>
      </Card>
    </Page>
  );
}

function NotificationPreferences() {
  const [enabled, setEnabled] = useState<NotificationEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void api.notificationPreferences()
      .then(({ items }) => setEnabled(items.filter((item) => item.enabled).map((item) => item.event)))
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  function toggle(event: NotificationEvent) {
    setEnabled((current) => current.includes(event) ? current.filter((value) => value !== event) : [...current, event]);
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      const { items } = await api.updateNotificationPreferences(enabled);
      setEnabled(items.filter((item) => item.enabled).map((item) => item.event));
      toast.success("Notification preferences saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <SectionHeader icon={BellRing} title="In-app notifications" description="Choose which run events appear in your notifications inbox. External email and chat channels are managed separately." />
      <CardContent className="grid gap-4">
        {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.entries(notificationLabels) as Array<[NotificationEvent, string]>).map(([event, label]) => (
            <label key={event} className="flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm">
              <input type="checkbox" checked={enabled.includes(event)} onChange={() => toggle(event)} className="accent-primary" />
              {label}
            </label>
          ))}
        </div>
        <div><Button size="sm" onClick={() => void save()} disabled={busy}>{busy ? "Saving…" : "Save preferences"}</Button></div>
      </CardContent>
    </Card>
  );
}

function PasswordDialog({ open, onOpenChange, hasPassword, onDone }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasPassword: boolean;
  onDone: () => void;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const issue = passwordProblem(next);
  const mismatch = Boolean(confirm) && confirm !== next;

  function change(value: boolean) {
    if (busy) return;
    if (!value) {
      setCurrent("");
      setNext("");
      setConfirm("");
      setTouched(false);
      setError("");
    }
    onOpenChange(value);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (issue || next !== confirm || (hasPassword && !current)) return;
    setBusy(true);
    setError("");
    try {
      await accountApi.changePassword({ current_password: hasPassword ? current : undefined, new_password: next });
      toast.success(hasPassword ? "Password changed. Other devices were signed out." : "Password set. You can now sign in with your email.");
      setBusy(false);
      setCurrent("");
      setNext("");
      setConfirm("");
      setTouched(false);
      onDone();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>{hasPassword ? "Change password" : "Set a password"}</DialogTitle>
            <DialogDescription>
              {hasPassword
                ? "Enter your current password, then choose a new one. Other devices will be signed out."
                : "Add a password so you can also sign in with your email address."}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <FieldGroup className="gap-4">
            {hasPassword && (
              <Field data-invalid={(touched && !current) || undefined}>
                <FieldLabel htmlFor="current-password">Current password</FieldLabel>
                <PasswordInput id="current-password" autoComplete="current-password" autoFocus value={current} onChange={setCurrent} invalid={touched && !current} />
                {touched && !current && <FieldError>Enter your current password.</FieldError>}
              </Field>
            )}
            <Field data-invalid={(touched && Boolean(issue)) || undefined}>
              <FieldLabel htmlFor="new-password">New password</FieldLabel>
              <PasswordInput id="new-password" autoComplete="new-password" autoFocus={!hasPassword} value={next} onChange={setNext} placeholder="At least 8 characters" invalid={touched && Boolean(issue)} />
              <PasswordStrength password={next} />
              {touched && issue && <FieldError>{issue}</FieldError>}
            </Field>
            <Field data-invalid={(touched && mismatch) || undefined}>
              <FieldLabel htmlFor="confirm-password">Confirm new password</FieldLabel>
              <PasswordInput id="confirm-password" autoComplete="new-password" value={confirm} onChange={setConfirm} invalid={touched && mismatch} />
              {touched && mismatch && <FieldError>Passwords don&apos;t match.</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => change(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !next || !confirm}>
              {busy && <Spinner data-icon="inline-start" />}
              {busy ? "Saving…" : hasPassword ? "Change password" : "Set password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
