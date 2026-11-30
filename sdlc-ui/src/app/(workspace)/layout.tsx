import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { WorkspaceShell } from "@/app/components/workspace-shell";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  // Restores the collapsed/expanded sidebar without a flash.
  const sidebarState = (await cookies()).get("sidebar_state")?.value;
  return <WorkspaceShell defaultOpen={sidebarState !== "false"}>{children}</WorkspaceShell>;
}
