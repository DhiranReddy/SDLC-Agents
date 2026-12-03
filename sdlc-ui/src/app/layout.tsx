import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { ThemeProvider } from "@/components/theme-provider";
import { ClientErrorListener } from "@/components/client-error-listener";
import { SessionExpiryNavigator } from "@/components/session-expiry-navigator";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "SDLC Agent — ship better software, with an agent on your team",
    template: "%s · SDLC Agent",
  },
  description:
    "Turn bugs, features and enhancement requests into focused, tested branches—with optional Jira and Azure Boards context.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} data-scroll-behavior="smooth" suppressHydrationWarning>
      <body className="min-h-svh font-sans">
        <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} storageKey="sdlc.theme" disableTransitionOnChange>
          <TooltipProvider delayDuration={250}>
            {children}
            <ClientErrorListener />
            <SessionExpiryNavigator />
            <Toaster position="bottom-right" richColors closeButton />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
