"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Building2, CircleAlert, CircleX, MailCheck, ShieldCheck, UserRound } from "lucide-react";
import { toast } from "sonner";
import { api, publishTeamChange, type CurrentUser } from "@/lib/api";
import { roleLabel, teamApi, type InviteLookup } from "@/lib/team-api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Logo } from "../components/ui";

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

type State =
  | { kind: "loading" }
  | { kind: "invalid"; message: string }
  | { kind: "ready"; invite: InviteLookup; user: CurrentUser | null };

export default function InvitePage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const value = new URLSearchParams(window.location.search).get("token") ?? "";
    setToken(value);
    if (!value) {
      setState({ kind: "invalid", message: "This invitation link is incomplete. Open the full link you were sent." });
      return;
    }
    void (async () => {
      try {
        const [invite, user] = await Promise.all([teamApi.lookupInvite(value), api.me().catch(() => null)]);
        if (active) setState({ kind: "ready", invite, user });
      } catch (reason) {
        if (active) setState({ kind: "invalid", message: errorText(reason) });
      }
    })();
    return () => { active = false; };
  }, []);

  const returnPath = `/invite?token=${encodeURIComponent(token)}`;
  const loginHref = (intent?: "signup") => `/login?${intent ? "intent=signup&" : ""}redirect_to=${encodeURIComponent(returnPath)}`;

  async function accept() {
    setBusy(true);
    setError("");
    try {
      const joined = await teamApi.acceptInvite(token);
      publishTeamChange();
      toast.success(`Welcome to ${joined.org_name}! You joined as ${roleLabel(joined.role)}.`);
      router.replace("/chat");
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  }

  async function switchAccount() {
    setBusy(true);
    await api.logout().catch(() => undefined);
    router.replace(loginHref());
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 bg-background px-5 py-12">
      <Logo />
      <Card className="w-full max-w-md animate-in fade-in slide-in-from-bottom-2 duration-500">
        <CardContent className="flex flex-col px-8 py-6">
          {state.kind === "loading" && (
            <div className="flex flex-col items-center text-center" role="status" aria-live="polite">
              <span className="grid size-12 place-items-center rounded-full bg-muted text-foreground"><Spinner className="size-6" /></span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em]">Checking your invitation</h1>
              <p className="mt-2 text-sm text-muted-foreground">One moment…</p>
            </div>
          )}

          {state.kind === "invalid" && (
            <div className="flex flex-col items-center text-center">
              <span className="grid size-12 place-items-center rounded-full bg-danger-soft text-destructive"><CircleX className="size-6" aria-hidden="true" /></span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em]">This invitation can&apos;t be used</h1>
              <p className="mt-2 text-sm text-muted-foreground" role="alert">{state.message}</p>
              <Button asChild className="mt-6 w-full"><Link href="/login">Go to sign in</Link></Button>
            </div>
          )}

          {state.kind === "ready" && (
            <InviteDetails
              invite={state.invite}
              user={state.user}
              busy={busy}
              error={error}
              loginHref={loginHref}
              onAccept={() => void accept()}
              onSwitchAccount={() => void switchAccount()}
            />
          )}
        </CardContent>
      </Card>
    </main>
  );
}

function InviteDetails({ invite, user, busy, error, loginHref, onAccept, onSwitchAccount }: {
  invite: InviteLookup;
  user: CurrentUser | null;
  busy: boolean;
  error: string;
  loginHref: (intent?: "signup") => string;
  onAccept: () => void;
  onSwitchAccount: () => void;
}) {
  const unusable = invite.status === "accepted" ? "This invitation has already been used."
    : invite.status === "revoked" ? "This invitation was revoked. Ask a Super admin for a new one."
    : invite.status === "declined" ? "You declined this invitation. Ask a Super admin for a new one if you want to join."
    : invite.expired ? "This invitation has expired. Ask a Super admin for a new one."
    : null;
  const wrongAccount = Boolean(user && user.email.toLowerCase() !== invite.email.toLowerCase());
  const inviter = invite.inviter?.name ?? invite.inviter?.email;

  return (
    <div className="flex flex-col">
      <div className="flex flex-col items-center text-center">
        <span className="grid size-12 place-items-center rounded-full bg-secondary text-foreground"><MailCheck className="size-6" aria-hidden="true" /></span>
        <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-balance">Join {invite.org_name}</h1>
        <p className="mt-2 text-sm text-pretty text-muted-foreground">
          {inviter ? `${inviter} invited you` : "You've been invited"} to join the {invite.org_name} team on SDLC Agent.
        </p>
      </div>

      <dl className="mt-6 grid gap-3 rounded-lg border bg-muted/40 p-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="flex items-center gap-1.5 text-muted-foreground"><Building2 className="size-3.5" aria-hidden="true" /> Team</dt>
          <dd className="truncate font-medium">{invite.org_name}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="flex items-center gap-1.5 text-muted-foreground"><ShieldCheck className="size-3.5" aria-hidden="true" /> Role</dt>
          <dd className="font-medium">{roleLabel(invite.role)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="flex items-center gap-1.5 text-muted-foreground"><UserRound className="size-3.5" aria-hidden="true" /> For</dt>
          <dd className="truncate font-medium">{invite.email}</dd>
        </div>
      </dl>

      {(error || unusable) && (
        <Alert variant="destructive" className="mt-4">
          <CircleAlert />
          <AlertDescription>{error || unusable}</AlertDescription>
        </Alert>
      )}

      {unusable ? (
        <Button asChild variant="outline" className="mt-6 w-full">
          <Link href={user ? "/chat" : "/login"}>{user ? "Back to your team" : "Go to sign in"}</Link>
        </Button>
      ) : !user ? (
        <div className="mt-6 flex flex-col gap-2">
          <p className="text-center text-xs text-muted-foreground">Sign in or create an account with {invite.email} to accept.</p>
          <Button asChild className="w-full"><Link href={loginHref()}>Sign in to accept</Link></Button>
          <Button asChild variant="outline" className="w-full"><Link href={loginHref("signup")}>Create an account</Link></Button>
        </div>
      ) : wrongAccount ? (
        <div className="mt-6 flex flex-col gap-3">
          <Alert>
            <CircleAlert />
            <AlertDescription>You&apos;re signed in as {user.email}, but this invitation is for {invite.email}.</AlertDescription>
          </Alert>
          <Button className="w-full" disabled={busy} onClick={onSwitchAccount}>
            {busy && <Spinner data-icon="inline-start" />}
            Sign in with a different account
          </Button>
        </div>
      ) : (
        <div className="mt-6 flex flex-col gap-3">
          <Separator />
          <p className="text-center text-xs text-pretty text-muted-foreground">
            Signed in as <span className="font-medium text-foreground">{user.email}</span>. {invite.org_name} is added to your teams and becomes your current team — you keep access to {user.org.name}{user.teams.length > 1 ? " and your other teams" : ""}.
          </p>
          <Button className="w-full" disabled={busy} onClick={onAccept}>
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? "Joining…" : `Accept and join ${invite.org_name}`}
          </Button>
        </div>
      )}
    </div>
  );
}
