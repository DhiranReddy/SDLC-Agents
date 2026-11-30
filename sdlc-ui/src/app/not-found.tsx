import type { Metadata } from "next";
import { NotFoundState } from "./components/status-screens";
import { Logo } from "./components/ui";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-8 bg-background px-5 py-12">
      <Logo />
      <NotFoundState homeHref="/" homeLabel="Go home" className="max-w-md flex-none bg-card" />
    </main>
  );
}