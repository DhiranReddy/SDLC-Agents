"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { teamApi, type CreatedTeam, type Role } from "@/lib/team-api";
import { api, ApiError, publishTeamChange } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RoleSelect } from "./role-select";
import { InviteLink } from "./invite-form";

type Draft = { name: string; request_id: string; invitations: Array<{ email: string; role: Role }> };

/** Shared by first-run setup and the workspace team dialog. */
export function TeamSetupForm({ email, onDone, onStarted }: { email: string; onDone: () => void | Promise<void>; onStarted?: (started: boolean) => void }) {
  const key = `team-setup:${email.toLowerCase()}`;
  const [name, setName] = useState("");
  const [rows, setRows] = useState<Array<{ email: string; role: Role }>>([{ email: "", role: "contributor" }]);
  const [pending, setPending] = useState<Draft | null>(null);
  const [created, setCreated] = useState<CreatedTeam | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [personalProjects, setPersonalProjects] = useState<Array<{ id: string; name: string; repository_url: string }>>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [enabled, setEnabled] = useState<string[]>([]);
  const [projectError, setProjectError] = useState("");
  const doneRef = useRef(onDone);
  const autoFinishStarted = useRef(false);

  useEffect(() => { doneRef.current = onDone; }, [onDone]);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) {
        const draft = JSON.parse(saved) as Draft;
        setPending(draft); setName(draft.name); setRows(draft.invitations);
        onStarted?.(true);
      }
    } catch { /* A missing or malformed draft can be ignored. */ }
  }, [key, onStarted]);

  useEffect(() => {
    if (!created) return;
    let active = true;
    void (async () => {
      const personal = await teamApi.personalProjects();
      if (!active) return;
      setPersonalProjects(personal.items);
      if (!personal.items.length && !created.invitations?.length && !autoFinishStarted.current) {
        autoFinishStarted.current = true;
        setBusy(true);
        try {
          await doneRef.current();
          sessionStorage.removeItem(key);
        } catch (reason) {
          if (active) setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
          if (active) setBusy(false);
        }
        return;
      }
      if (!personal.items.length) return;
      const team = await api.projects();
      if (!active) return;
      setEnabled(personal.items.filter((project) => team.items.some((item) => item.repository.url === project.repository_url)).map((item) => item.id));
    })().catch((reason: unknown) => { if (active) setProjectError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [created, key]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draft = pending ?? { name: name.trim(), request_id: crypto.randomUUID(), invitations: rows.filter((row) => row.email.trim()).map((row) => ({ ...row, email: row.email.trim() })) };
    setPending(draft);
    sessionStorage.setItem(key, JSON.stringify(draft));
    onStarted?.(true);
    setBusy(true); setError("");
    try {
      const team = await teamApi.createTeam(draft.name, { request_id: draft.request_id, invitations: draft.invitations });
      publishTeamChange();
      setCreated(team);
    } catch (reason) {
      if (reason instanceof ApiError && (reason.status === 400 || reason.status === 422)) {
        sessionStorage.removeItem(key);
        setPending(null);
        onStarted?.(false);
      }
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  if (created) return (
    <div className="space-y-4">
      <p className="text-sm font-medium">{created.name} created. You are its Super admin.</p>
      <p className="text-sm text-muted-foreground">Your personal projects and private history remain private. To enable a repository for this team, choose it again in the team&apos;s repository picker; access is revalidated and no personal history is copied.</p>
      {created.invitations?.map((invite) => (
        <div key={invite.id} className="space-y-2 rounded-lg border p-3">
          <p className="text-sm">{invite.email} · {invite.role.replaceAll("_", " ")}</p>
          <InviteLink invite={{ ...invite, emailed: invite.delivery === "emailed" }} />
        </div>
      ))}
      {personalProjects.length > 0 && <div className="space-y-2">
        <p className="text-sm font-medium">Enable personal projects in this new team (optional)</p>
        <p className="text-xs text-muted-foreground">Each selected repository is revalidated using your current provider access. Ticket connections, chats, history and personal settings are not copied.</p>
        {personalProjects.map((project) => <label key={project.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" disabled={enabled.includes(project.id) || busy} checked={selected.includes(project.id) || enabled.includes(project.id)}
            onChange={(event) => setSelected((current) => event.target.checked ? [...current, project.id] : current.filter((id) => id !== project.id))} />
          {project.name} {enabled.includes(project.id) ? "· enabled" : ""}
        </label>)}
        <Button type="button" variant="outline" disabled={!selected.length || busy} onClick={() => {
          setBusy(true); setProjectError("");
          void (async () => {
            for (const id of selected) {
              try {
                await teamApi.enablePersonalProject(id);
                setEnabled((current) => [...current, id]);
                setSelected((current) => current.filter((item) => item !== id));
              } catch (reason) { setProjectError((current) => `${current}${current ? " " : ""}${personalProjects.find((item) => item.id === id)?.name}: ${reason instanceof Error ? reason.message : String(reason)}`); }
            }
            setBusy(false);
          })();
        }}>Enable selected projects</Button>
      </div>}
      {projectError && <p role="alert" className="text-sm text-destructive">{projectError}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" disabled={busy} onClick={() => {
        setBusy(true); setError("");
        void Promise.resolve().then(onDone).then(() => sessionStorage.removeItem(key)).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason))).finally(() => setBusy(false));
      }}>Done</Button>
    </div>
  );

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {pending && <p className="text-sm text-muted-foreground">Retry the same request to safely recover its result without creating another team.</p>}
      <label className="block text-sm font-medium">Team name
        <Input value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={100} required disabled={!!pending || busy} />
      </label>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Team members</legend>
        <p className="text-sm text-muted-foreground">You are the team&apos;s Super admin. Add members and choose their roles below; they join after accepting an invitation. Empty member rows are optional.</p>
        <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
          <label className="block text-sm font-medium">Your email
            <Input value={email} readOnly disabled />
          </label>
          <label className="block text-sm font-medium">Your role
            <Input value="Super admin" readOnly disabled />
          </label>
        </div>
        {rows.map((row, index) => (
          <div className="grid items-end gap-2 sm:grid-cols-[1fr_12rem_auto]" key={index}>
            <label className="block text-sm font-medium">Member {index + 1} email
              <Input type="email" placeholder="colleague@company.com" value={row.email} disabled={!!pending || busy} onChange={(event) => setRows((current) => current.map((item, i) => i === index ? { ...item, email: event.target.value } : item))} />
            </label>
            <div className="space-y-1">
              <label htmlFor={`setup-role-${index}`} className="text-sm font-medium">Role</label>
              <RoleSelect id={`setup-role-${index}`} label={`Member ${index + 1} role`} value={row.role} onChange={(role) => setRows((current) => current.map((item, i) => i === index ? { ...item, role } : item))} disabled={!!pending || busy} />
            </div>
            <Button type="button" variant="outline" aria-label={`Remove member ${index + 1}`} disabled={!!pending || busy} onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>Remove</Button>
          </div>
        ))}
        <Button type="button" variant="outline" disabled={!!pending || busy} onClick={() => setRows((current) => [...current, { email: "", role: "contributor" }])}>Add another member</Button>
      </fieldset>
      <div><Button type="submit" disabled={busy || name.trim().length < 2}>{busy ? "Creating…" : pending ? "Retry creation" : "Create team"}</Button></div>
    </form>
  );
}
