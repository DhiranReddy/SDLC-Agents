import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "SDLC Agent — ship better software, with an agent on your team",
    template: "%s · SDLC Agent",
  },
  description:
    "Turn Jira and Azure Boards tickets into reviewed, tested pull requests with an AI software engineering agent.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body>
        {children}
      </body>
    </html>
  );
}
