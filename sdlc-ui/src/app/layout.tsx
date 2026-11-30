import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agentic SDLC",
  description: "Analyse, approve, and ship code changes with a human in the loop.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <div className="wrap">
            <h1>
              <Link href="/">Agentic SDLC</Link>
            </h1>
            <span className="env">phase 0 · dev auth</span>
          </div>
        </header>
        <main className="wrap">{children}</main>
      </body>
    </html>
  );
}
