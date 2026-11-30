"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowUpRight, ShieldCheck, UserRound } from "lucide-react";
import { api, type CurrentUser } from "@/lib/api";
import { UiIcon } from "../../components/ui-icon";

export default function SettingsPage() {
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.me().then(setUser).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  async function signOut() {
    setBusy(true);
    try {
      await api.logout();
      router.replace("/");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }

  return (
    <div className="page-stack">
      <div className="page-heading-row"><div><span className="section-overline">YOUR ACCOUNT</span><h1>Settings</h1><p>Manage your profile and session security.</p></div></div>
      {error && <div className="form-alert">{error}</div>}
      <section className="settings-card">
        <div className="settings-card-heading"><span><UiIcon icon={UserRound} size={16} /></span><span className="section-overline">PROFILE</span></div>
        <div className="settings-profile"><span className="settings-avatar">{(user?.name?.[0] ?? user?.email[0] ?? "U").toUpperCase()}</span><div><h2>{user?.name ?? "Loading profile…"}</h2><p>{user?.email}</p></div></div>
        <div className="detail-pair"><span>Workspace</span><strong>{user?.org.name ?? "—"}</strong></div>
        <div className="detail-pair"><span>Role</span><strong>{user?.role.replaceAll("_", " ") ?? "—"}</strong></div>
        <div className="detail-pair"><span>Session</span><strong>{user ? `${user.session.access_ttl_minutes} min access · refresh rotates securely` : "—"}</strong></div>
      </section>
      <section className="settings-card danger-zone"><div className="settings-card-heading"><span><UiIcon icon={ShieldCheck} size={16} /></span><span className="section-overline">SESSION</span></div><h2>Sign out</h2><p>End this session on this device. Your projects and integrations will remain connected.</p><button className="button button-outline" disabled={busy} onClick={() => void signOut()}>{busy ? "Signing out…" : "Sign out"} <UiIcon icon={ArrowUpRight} size={14} /></button></section>
    </div>
  );
}
