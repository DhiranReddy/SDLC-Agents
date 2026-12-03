"use client";

import Link from "next/link";
import { Home, RotateCw, SearchX, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { useErrorReference } from "@/lib/use-error-reference";

type RouteError = Error & { digest?: string };

/** Shared body for error boundaries: retry + a way home; error details only outside production. */
export function ErrorState({ error, reset, homeHref, homeLabel, className }: { error: RouteError; reset: () => void; homeHref: string; homeLabel: string; className?: string }) {
  const reference = useErrorReference(error);

  const showDetails = process.env.NODE_ENV !== "production";

  return (
    <Empty className={cn("border border-dashed bg-card/50 py-16", className)} role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="bg-danger-soft text-destructive"><TriangleAlert aria-hidden="true" /></EmptyMedia>
        <EmptyTitle className="text-base">Something went wrong</EmptyTitle>
        <EmptyDescription>
          This page hit an unexpected error. Try again — if it keeps happening, reload the app.
          {reference && <span className="mt-1 block font-mono text-xs">Reference: {reference}</span>}
        </EmptyDescription>
        {showDetails && error.message && (
          <pre className="mt-2 max-h-40 w-full overflow-auto rounded-md bg-muted px-3 py-2 text-left font-mono text-xs whitespace-pre-wrap text-muted-foreground">{error.message}</pre>
        )}
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button onClick={reset}><RotateCw data-icon="inline-start" /> Try again</Button>
        <Button variant="outline" asChild><Link href={homeHref}><Home data-icon="inline-start" /> {homeLabel}</Link></Button>
      </EmptyContent>
    </Empty>
  );
}

export function NotFoundState({ homeHref, homeLabel, className }: { homeHref: string; homeLabel: string; className?: string }) {
  return (
    <Empty className={cn("border border-dashed bg-card/50 py-16", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon"><SearchX aria-hidden="true" /></EmptyMedia>
        <p className="font-mono text-xs text-muted-foreground">404</p>
        <EmptyTitle className="text-base">Page not found</EmptyTitle>
        <EmptyDescription>The page you&apos;re looking for doesn&apos;t exist or has moved.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild><Link href={homeHref}><Home data-icon="inline-start" /> {homeLabel}</Link></Button>
      </EmptyContent>
    </Empty>
  );
}
