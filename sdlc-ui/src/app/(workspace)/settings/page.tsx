"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ArrowUpRight, Building2, Cable, CircleAlert, KeyRound, LogOut, ShieldCheck, UserRound } from "lucide-react";
import { api, type SignInMethod } from "@/lib/api";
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
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { GitHubMark, GoogleMark } from "../../components/brand-marks";
import { IconTile, Page, PageHeader, StatusBadge } from "../../components/ui";
import { UserAvatar, useWorkspace } from "../../components/workspace-shell";

const methods: Array<{ id: SignInMethod; label: string; icon: ReactNode }> = [
  { id: "github", label: "GitHub", icon: <GitHubMark width={16} height={16} /> },
  { id: "google", label: "Google", icon: <GoogleMark width={16} height={16} /> },
  { id: "password", label: "Email and password", icon: <KeyRound className="size-4" aria-hidden="true" /> },
];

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
              <dt className="flex items-center gap-1.5 text-muted-foreground"><Building2 className="size-3.5" aria-hidden="true" /> Workspace</dt>
              <dd className="truncate font-medium">{user.org.name}</dd>
            </div>
            <div className="space-y-1">
              <dt className="flex items-center gap-1.5 text-muted-foreground"><ShieldCheck className="size-3.5" aria-hidden="true" /> Role</dt>
              <dd><StatusBadge tone="brand" className="capitalize">{user.role.replaceAll("_", " ")}</StatusBadge></dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <SectionHeader
          icon={KeyRound}
          title="Sign-in methods"
          description={passwordOnly
            ? "You sign in with email and password. This address hasn't been verified through Google or GitHub, so signing in with them would create a separate account."
            : `Each enabled method signs you in to this account. Google and GitHub sign-ins that verify ${user.email} are linked automatically.`}
        />
        <CardContent>
          <ItemGroup className="gap-2">
            {methods.map((method) => {
              const enabled = user.sign_in_methods.includes(method.id);
              return (
                <Item key={method.id} variant="outline" size="sm">
                  <ItemMedia><IconTile tone={enabled ? "brand" : "neutral"} className="size-8">{method.icon}</IconTile></ItemMedia>
                  <ItemContent><ItemTitle>{method.label}</ItemTitle></ItemContent>
                  <ItemActions>
                    {enabled ? <StatusBadge tone="success">Enabled</StatusBadge> : <StatusBadge>Not set up</StatusBadge>}
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
        </CardContent>
      </Card>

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
