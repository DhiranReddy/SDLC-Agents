"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import { accountApi } from "@/lib/account-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Logo } from "../components/ui";

type State = { status: "working" } | { status: "done" } | { status: "failed"; message: string };

export default function VerifyEmailPage() {
  const [state, setState] = useState<State>({ status: "working" });
  const started = useRef(false);

  useEffect(() => {
    // Tokens are single use, so never send the same one twice (React may run effects twice in development).
    if (started.current) return;
    started.current = true;
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) {
      setState({ status: "failed", message: "This verification link is incomplete. Open the link from your email again." });
      return;
    }
    window.history.replaceState(null, "", "/verify-email");
    accountApi.verifyEmail(token)
      .then(() => setState({ status: "done" }))
      .catch((reason: unknown) => setState({ status: "failed", message: reason instanceof Error ? reason.message : String(reason) }));
  }, []);

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 bg-background px-5 py-12">
      <Logo />
      <Card className="w-full max-w-sm animate-in fade-in slide-in-from-bottom-2 duration-500">
        <CardContent className="flex flex-col items-center px-8 py-6 text-center">
          {state.status === "working" && (
            <div className="flex flex-col items-center" role="status" aria-live="polite">
              <span className="grid size-12 place-items-center rounded-full bg-muted text-foreground">
                <Spinner className="size-6" />
              </span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-foreground">Verifying your email</h1>
              <p className="mt-2 text-sm text-muted-foreground">This only takes a moment…</p>
            </div>
          )}
          {state.status === "done" && (
            <>
              <span className="grid size-12 place-items-center rounded-full bg-success-soft text-success">
                <CircleCheck className="size-6" aria-hidden="true" />
              </span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-foreground">Email verified</h1>
              <p className="mt-2 text-sm text-muted-foreground" role="status">
                Thanks for confirming your address. You can now also sign in with Google or GitHub using the same email.
              </p>
              <Button asChild className="mt-6 w-full">
                <Link href="/chat">Continue</Link>
              </Button>
            </>
          )}
          {state.status === "failed" && (
            <>
              <span className="grid size-12 place-items-center rounded-full bg-danger-soft text-destructive">
                <CircleX className="size-6" aria-hidden="true" />
              </span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-foreground">We couldn&apos;t verify your email</h1>
              <p className="mt-2 text-sm text-muted-foreground" role="alert">{state.message}</p>
              <p className="mt-2 text-xs text-muted-foreground">You can send a new link from Settings → Sign-in methods.</p>
              <Button asChild className="mt-6 w-full">
                <Link href="/settings">Continue</Link>
              </Button>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
