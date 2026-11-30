"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  Cable,
  ChevronDown,
  CircleHelp,
  FolderKanban,
  LayoutDashboard,
  LogOut,
  MessageSquareText,
  Workflow,
} from "lucide-react";
import { api, type CurrentUser } from "@/lib/api";
import { UiIcon } from "./ui-icon";

const navigation = [
  { href: "/workspace", label: "Overview", icon: LayoutDashboard },
  { href: "/chat", label: "Agent chat", icon: MessageSquareText },
  { href: "/projects", label: "Projects", icon: FolderKanban },
  { href: "/integrations", label: "Integrations", icon: Cable },
  { href: "/runs", label: "Fix runs", icon: Workflow },
];

export function WorkspaceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const current = await api.me();
        if (!active) return;
        setUser(current);
        const { items } = await api.projects();
        if (active && items.length === 0 && pathname !== "/projects") {
          router.replace("/onboarding");
        }
      } catch {
        if (active) router.replace("/login");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [pathname, router]);

  async function signOut() {
    await api.logout();
    router.replace("/");
  }

  if (loading || !user) {
    return (
      <div className="app-loading">
        <span className="brand-symbol">s</span>
        <span>Opening your workspace…</span>
      </div>
    );
  }

  return (
    <div className="workspace-frame">
      <aside className="sidebar">
        <Link className="brand sidebar-brand" href="/workspace">
          <span className="brand-symbol">s</span>
          <span>SDLC<span className="brand-light">Agent</span></span>
        </Link>
        <div className="workspace-switcher">
          <span className="workspace-avatar">{(user.org.name[0] ?? "W").toUpperCase()}</span>
          <span className="workspace-switcher-copy"><strong>{user.org.name}</strong><small>Workspace</small></span>
          <UiIcon icon={ChevronDown} size={15} className="switcher-chevron" />
        </div>
        <div className="nav-caption">WORKSPACE</div>
        <nav className="side-nav" aria-label="Workspace navigation">
          {navigation.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link className={active ? "side-link active" : "side-link"} href={item.href} key={item.href}>
                <span className="side-glyph"><UiIcon icon={item.icon} size={17} /></span>
                <span>{item.label}</span>
                {item.href === "/chat" && <span className="nav-new">NEW</span>}
              </Link>
            );
          })}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-help">
          <span className="help-mark"><UiIcon icon={CircleHelp} size={15} /></span>
          <div><strong>Need a hand?</strong><small>Learn how the agent works</small></div>
          <span className="help-arrow"><UiIcon icon={ArrowUpRight} size={14} /></span>
        </div>
        <div className="sidebar-user">
          <span className="user-avatar">{(user.name?.[0] ?? user.email[0]).toUpperCase()}</span>
          <span className="user-copy"><strong>{user.name ?? user.email}</strong><small>{user.role.replaceAll("_", " ")}</small></span>
          <button className="icon-button signout-button" onClick={() => void signOut()} title="Sign out" aria-label="Sign out"><UiIcon icon={LogOut} size={15} /></button>
        </div>
      </aside>
      <div className="workspace-main">
        <header className="workspace-topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="breadcrumb-separator">/</span><strong>{navigation.find((item) => pathname.startsWith(item.href))?.label ?? "Overview"}</strong></div>
          <div className="topbar-actions"><span className="secure-label"><span /> Secure workspace</span><button className="avatar-button" onClick={() => router.push("/settings")} title="Account settings">{(user.name?.[0] ?? user.email[0]).toUpperCase()}</button></div>
        </header>
        <main className="workspace-content">{children}</main>
      </div>
    </div>
  );
}
