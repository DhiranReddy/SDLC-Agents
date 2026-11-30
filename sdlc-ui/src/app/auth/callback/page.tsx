"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CircleX, LoaderCircle } from "lucide-react";
import { api } from "@/lib/api";
import { UiIcon } from "../../components/ui-icon";

export default function AuthCallbackPage() {
  const router = useRouter();
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const next = params.get("new_user") === "1"
      ? "/onboarding"
      : safePath(params.get("redirect_to")) ?? "/workspace";

    void api.refreshSession()
      .then((session) => {
        if (!session) throw new Error("Your sign-in session could not be established.");
        if (active) router.replace(next === "/" ? "/workspace" : next);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });

    return () => {
      active = false;
    };
  }, [router]);

  return (
    <main className="callback-page">
      <Link className="brand" href="/"><span className="brand-symbol">s</span><span>SDLC<span className="brand-light">Agent</span></span></Link>
      {error ? (
        <section className="callback-card">
          <span className="callback-icon error-icon"><UiIcon icon={CircleX} size={22} /></span>
          <h1>We couldn&apos;t finish signing you in</h1>
          <p>{error}</p>
          <Link className="button button-dark" href="/login">Try again</Link>
        </section>
      ) : (
        <section className="callback-card">
          <span className="callback-icon"><UiIcon icon={LoaderCircle} size={22} className="icon-spin" /></span>
          <h1>Opening your workspace</h1>
          <p>Finishing your secure sign-in…</p>
        </section>
      )}
    </main>
  );
}

function safePath(value: string | null): string | null {
  return value && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")
    ? value
    : null;
}
