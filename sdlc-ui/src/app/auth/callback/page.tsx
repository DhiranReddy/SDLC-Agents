"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CircleX } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Logo } from "../../components/ui";

export default function AuthCallbackPage() {
  const router = useRouter();
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const requested = safePath(params.get("redirect_to"));
    const next = params.get("new_user") === "1" && !requested?.startsWith("/invite")
      ? "/onboarding"
      : requested ?? "/chat";

    void api.refreshSession()
      .then((session) => {
        if (!session) throw new Error("Your sign-in session could not be established.");
        if (active) router.replace(next === "/" ? "/chat" : next);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });

    return () => {
      active = false;
    };
  }, [router]);

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 bg-background px-5 py-12">
      <Logo />
      <Card className="w-full max-w-sm animate-in fade-in slide-in-from-bottom-2 duration-500">
        <CardContent className="flex flex-col items-center px-8 py-6 text-center">
          {error ? (
            <>
              <span className="grid size-12 place-items-center rounded-full bg-danger-soft text-destructive">
                <CircleX className="size-6" aria-hidden="true" />
              </span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-foreground">We couldn&apos;t finish signing you in</h1>
              <p className="mt-2 text-sm text-muted-foreground" role="alert">{error}</p>
              <Button asChild className="mt-6 w-full">
                <Link href="/login">Try again</Link>
              </Button>
            </>
          ) : (
            <div className="flex flex-col items-center" role="status" aria-live="polite">
              <span className="grid size-12 place-items-center rounded-full bg-muted text-foreground">
                <Spinner className="size-6" />
              </span>
              <h1 className="mt-5 text-lg font-semibold tracking-[-0.02em] text-foreground">Opening your workspace</h1>
              <p className="mt-2 text-sm text-muted-foreground">Finishing your secure sign-in…</p>
            </div>
          )}
        </CardContent>
      </Card>
    </main>
  );
}

function safePath(value: string | null): string | null {
  return value && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")
    ? value
    : null;
}
