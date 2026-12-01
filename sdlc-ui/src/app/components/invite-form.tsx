"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Check, CircleAlert, Copy, MailCheck, MailWarning } from "lucide-react";
import { toast } from "sonner";
import { teamApi, type CreatedInvite, type Role } from "@/lib/team-api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { RoleSelect } from "./role-select";

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** Shareable invite link with a copy button and whether it was also emailed. */
export function InviteLink({ invite }: { invite: CreatedInvite }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(invite.invite_url);
      setCopied(true);
      toast.success("Invite link copied.");
    } catch {
      toast.error("Couldn't copy automatically; select the link and copy it.");
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <InputGroup>
        <InputGroupInput readOnly value={invite.invite_url} aria-label={`Invite link for ${invite.email}`} onFocus={(event) => event.currentTarget.select()} className="font-mono text-xs" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton onClick={() => void copy()} aria-label="Copy invite link">
            {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {invite.emailed
          ? <><MailCheck className="size-3.5 text-success" aria-hidden="true" /> We emailed this link to {invite.email}.</>
          : <><MailWarning className="size-3.5 text-warning" aria-hidden="true" /> Email isn&apos;t configured, so the link was not sent — share it with {invite.email} yourself.</>}
      </p>
    </div>
  );
}

/** Email + role form that creates an invitation; calls onInvited with the created invite (including its link). */
export function InviteForm({ onInvited, actions, idPrefix = "invite" }: {
  onInvited: (invite: CreatedInvite) => void | Promise<void>;
  /** Extra buttons placed before the submit button (e.g. Cancel). */
  actions?: ReactNode;
  idPrefix?: string;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("contributor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const invite = await teamApi.invite({ email: email.trim(), role });
      toast.success(`Invitation created for ${invite.email}.`);
      setEmail("");
      await onInvited(invite);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <FieldGroup className="gap-4">
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-email`}>Email</FieldLabel>
            <Input id={`${idPrefix}-email`} type="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="teammate@company.com" required />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-role`}>Role</FieldLabel>
            <RoleSelect id={`${idPrefix}-role`} value={role} onChange={setRole} />
          </Field>
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {actions}
          <Button type="submit" disabled={busy || !email.trim()}>
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? "Creating…" : "Create invite"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
