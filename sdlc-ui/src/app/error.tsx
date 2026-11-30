"use client";

import { ErrorState } from "./components/status-screens";
import { Logo } from "./components/ui";

export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 bg-background px-5 py-12">
      <Logo />
      <ErrorState error={error} reset={reset} homeHref="/" homeLabel="Go home" className="max-w-md flex-none bg-card" />
    </main>
  );
}