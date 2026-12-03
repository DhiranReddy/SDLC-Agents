"use client";

import { useEffect, useState } from "react";
import { clientErrorReference, reportClientError } from "./client-errors";

export function useErrorReference(error: Error): string | undefined {
  const [reported, setReported] = useState<{ error: Error; reference?: string }>();
  useEffect(() => {
    let active = true;
    setReported({ error, reference: clientErrorReference(error) });
    void reportClientError(error, "browser.boundary").then((reference) => {
      if (active) setReported({ error, reference });
    });
    return () => { active = false; };
  }, [error]);
  return reported?.error === error ? reported.reference : undefined;
}
