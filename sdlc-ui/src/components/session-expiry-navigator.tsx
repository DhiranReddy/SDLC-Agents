"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { setSessionExpiredNavigator } from "@/lib/api";

/** Routes session-expiry redirects through the Next router so the toast survives the navigation. */
export function SessionExpiryNavigator() {
  const router = useRouter();
  useEffect(() => {
    setSessionExpiredNavigator((href) => router.replace(href));
    return () => setSessionExpiredNavigator(null);
  }, [router]);
  return null;
}
