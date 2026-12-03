"use client";

import { useEffect, useState, type FormEvent } from "react";
import { CircleAlert, Save, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useWorkspace } from "./workspace-shell";

export interface TicketAutomationSettingsProps {
  projectId: string;
  projectName: string;
}

/** Mount from project settings: <TicketAutomationSettings projectId={project.id} projectName={project.name} /> */
export function TicketAutomationSettings({ projectId, projectName }: TicketAutomationSettingsProps) {
  const { user } = useWorkspace();
  const [enabled, setEnabled] = useState(false);
  const [label, setLabel] = useState("agent-fix");
  const [provider, setProvider] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    api.ticketAutomationConfig(projectId)
      .then((result) => {
        if (!active) return;
        setEnabled(result.config.enabled);
        setLabel(result.config.trigger_label);
        setProvider(result.ticket_provider);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [projectId]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api.updateTicketAutomationConfig(projectId, { enabled, trigger_label: label.trim() });
      setEnabled(result.config.enabled);
      setLabel(result.config.trigger_label);
      setProvider(result.ticket_provider);
      toast.success(`${projectName} ticket automation settings saved.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!user.permissions.manage_team) {
    return <Alert><ShieldCheck /><AlertDescription>Ticket automation triggers are managed by a Super admin.</AlertDescription></Alert>;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" /> Ticket automation</CardTitle>
        <CardDescription>
          {provider ? `Connected to ${provider === "jira" ? "Jira" : "Azure Boards"}.` : "Connect Jira or Azure Boards before enabling a trigger."}
          {" "}A matching ticket event creates a proposal only; a team member must review and explicitly approve it before any fix starts.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && <Alert variant="destructive" className="mb-4"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
        <form onSubmit={save} className="grid gap-4">
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
            <input type="checkbox" checked={enabled} disabled={loading || !provider} onChange={(event) => setEnabled(event.target.checked)} className="mt-1 accent-primary" />
            <span><span className="font-medium">Enable ticket-triggered proposals</span><span className="mt-1 block text-muted-foreground">No inbound ticket event will start model work automatically.</span></span>
          </label>
          <Field>
            <FieldLabel htmlFor={`automation-label-${projectId}`}>Trigger label</FieldLabel>
            <Input id={`automation-label-${projectId}`} value={label} onChange={(event) => setLabel(event.target.value)} maxLength={100} required disabled={loading} />
            <FieldDescription>Case-insensitive exact match on the live ticket, e.g. agent-fix.</FieldDescription>
          </Field>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || loading || !label.trim()}>
              <Save data-icon="inline-start" /> {busy ? "Saving…" : "Save automation"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export default TicketAutomationSettings;
