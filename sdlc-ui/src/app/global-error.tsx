"use client";

import Link from "next/link";
import { useErrorReference } from "@/lib/use-error-reference";
import "./globals.css";

/** Last-resort boundary for errors in the root layout itself; it replaces the whole document. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const reference = useErrorReference(error);

  return (
    <html lang="en">
      <body className="min-h-svh bg-background font-sans text-foreground antialiased">
        <main className="flex min-h-svh flex-col items-center justify-center gap-4 px-5 text-center" role="alert">
          <h1 className="text-lg font-semibold tracking-tight">Something went wrong</h1>
          <p className="max-w-sm text-sm text-muted-foreground">
            The app hit an unexpected error. Try again, or return to the home page.
            {reference && <span className="mt-1 block font-mono text-xs">Reference: {reference}</span>}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={reset} className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50">Try again</button>
            <Link href="/" className="inline-flex h-9 items-center rounded-md border bg-background px-4 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">Go home</Link>
          </div>
        </main>
      </body>
    </html>
  );
}