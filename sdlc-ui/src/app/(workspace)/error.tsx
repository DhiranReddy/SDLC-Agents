"use client";

import { ErrorState } from "../components/status-screens";
import { Page } from "../components/ui";

export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <Page>
      <ErrorState error={error} reset={reset} homeHref="/workspace" homeLabel="Back to overview" />
    </Page>
  );
}