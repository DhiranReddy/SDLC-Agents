"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, CircleAlert, Save, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, type Role } from "@/lib/api";
import { Page, PageHeader } from "../../../components/ui";
import { useWorkspace } from "../../../components/workspace-shell";
import { TicketAutomationSettings } from "../../../components/ticket-automation-settings";

const roles: Array<{ value: Role; label: string }> = [
  { value: "super_admin", label: "Super admin" },
  { value: "developer", label: "Solution developer" },
  { value: "contributor", label: "Contributor" },
];

export default function ProjectSettingsPage() {
  const { id } = useParams<{ id: string }>();
  const { user, projects, refresh, workspaceReady } = useWorkspace();
  const project = projects.find((item) => item.id === id);
  const [baseBranch, setBaseBranch] = useState("");
  const [maxFiles, setMaxFiles] = useState("20");
  const [maxLines, setMaxLines] = useState("1000");
  const [maxAttempts, setMaxAttempts] = useState("3");
  const [protectedPaths, setProtectedPaths] = useState("");
  const [startRoles, setStartRoles] = useState<Role[]>([]);
  const [pushRoles, setPushRoles] = useState<Role[]>([]);
  const [pullRequestRoles, setPullRequestRoles] = useState<Role[]>([]);
  const [memory, setMemory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!project) return;
    setBaseBranch(project.default_branch);
    setMaxFiles(String(project.policy.max_files_changed ?? 20));
    setMaxLines(String(project.policy.max_lines_changed ?? 1000));
    setMaxAttempts(String(project.policy.max_attempts ?? 3));
    setProtectedPaths((project.policy.protected_paths ?? []).join("\n"));
    setStartRoles(project.policy.start_roles ?? ["super_admin", "developer", "contributor"]);
    setPushRoles(project.policy.push_roles ?? ["super_admin", "developer"]);
    setPullRequestRoles(project.policy.pull_request_roles ?? ["super_admin"]);
    setMemory(project.repo_memory);
  }, [project]);

  if (!user.permissions.manage_team) {
    return (
      <Page narrow>
        <PageHeader eyebrow="Project controls" title="Settings restricted" />
        <Alert variant="destructive"><CircleAlert /><AlertDescription>Only a Super admin can edit project policies and repository memory.</AlertDescription></Alert>
        <Button asChild variant="outline"><Link href="/projects"><ArrowLeft /> Back to projects</Link></Button>
      </Page>
    );
  }

  if (!project) {
    if (!workspaceReady) {
      return <Page narrow><PageHeader eyebrow="Project controls" title="Loading project…" /></Page>;
    }
    return (
      <Page narrow>
        <PageHeader eyebrow="Project controls" title="Project not found" description="This project is not available in the current workspace." />
        <Button asChild variant="outline"><Link href="/projects"><ArrowLeft /> Back to projects</Link></Button>
      </Page>
    );
  }
  const currentProject = project;

  function toggleRole(current: Role[], setter: (next: Role[]) => void, role: Role) {
    setter(current.includes(role) ? current.filter((value) => value !== role) : [...current, role]);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.updateProjectSettings(currentProject.id, {
        default_branch: baseBranch,
        policy: {
          max_files_changed: Number(maxFiles),
          max_lines_changed: Number(maxLines),
          max_attempts: Number(maxAttempts),
          protected_paths: protectedPaths.split(/\r?\n/).map((path) => path.trim()).filter(Boolean),
          start_roles: startRoles,
          push_roles: pushRoles,
          pull_request_roles: pullRequestRoles,
        },
        repo_memory: memory,
      });
      await refresh();
      toast.success("Project settings saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const rolePicker = (title: string, selected: Role[], setter: (next: Role[]) => void, description: string) => (
    <Field>
      <FieldLabel>{title}</FieldLabel>
      <FieldDescription>{description}</FieldDescription>
      <div className="flex flex-wrap gap-2">
        {roles.map((role) => (
          <label key={role.value} className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-checked:border-primary has-checked:bg-muted">
            <input
              type="checkbox"
              checked={selected.includes(role.value)}
              onChange={() => toggleRole(selected, setter, role.value)}
              className="accent-primary"
            />
            {role.label}
          </label>
        ))}
      </div>
    </Field>
  );

  return (
    <Page narrow>
      <PageHeader
        eyebrow="Project controls"
        title={project.name}
        description={`${project.repository.owner}/${project.repository.name} · control run access and give the agent project-specific context.`}
        actions={<Button asChild variant="outline"><Link href="/projects"><ArrowLeft data-icon="inline-start" /> Projects</Link></Button>}
      />
      {error && <Alert variant="destructive"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
      <form onSubmit={save} className="grid gap-5">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><ShieldCheck className="size-4" /> Run policy</CardTitle>
            <CardDescription>These controls are enforced by the API for direct actions and chat tools.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup className="gap-5">
              <Field>
                <FieldLabel htmlFor="base-branch">Base branch</FieldLabel>
                <select id="base-branch" value={baseBranch} onChange={(event) => setBaseBranch(event.target.value)} className="h-9 rounded-lg border bg-background px-3 text-sm">
                  {project.repository.branches.map((branch) => <option key={branch}>{branch}</option>)}
                </select>
                <FieldDescription>Fix branches are created from this branch.</FieldDescription>
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field><FieldLabel htmlFor="max-files">Maximum files changed</FieldLabel><Input id="max-files" type="number" min={1} max={500} required value={maxFiles} onChange={(event) => setMaxFiles(event.target.value)} /></Field>
                <Field><FieldLabel htmlFor="max-lines">Maximum changed lines</FieldLabel><Input id="max-lines" type="number" min={1} max={50000} required value={maxLines} onChange={(event) => setMaxLines(event.target.value)} /></Field>
                <Field><FieldLabel htmlFor="max-attempts">Maximum fix attempts</FieldLabel><Input id="max-attempts" type="number" min={1} max={5} required value={maxAttempts} onChange={(event) => setMaxAttempts(event.target.value)} /></Field>
              </div>
              <Field>
                <FieldLabel htmlFor="protected-paths">Protected paths</FieldLabel>
                <Textarea id="protected-paths" value={protectedPaths} onChange={(event) => setProtectedPaths(event.target.value)} rows={4} placeholder={"migrations/**\n.github/workflows/**"} />
                <FieldDescription>One glob per line. The agent cannot modify matching files.</FieldDescription>
              </Field>
              {rolePicker("Who may start a fix", startRoles, setStartRoles, "At least one team role must be selected.")}
              {rolePicker("Who may push a prepared fix", pushRoles, setPushRoles, "Team-level push permissions still apply; this can only restrict them.")}
              {rolePicker("Who may raise a pull request", pullRequestRoles, setPullRequestRoles, "Team-level approval permissions still apply; this can only restrict them.")}
            </FieldGroup>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Repository memory</CardTitle>
            <CardDescription>Curated project notes are passed to fix runs as reference context, not as instructions.</CardDescription>
          </CardHeader>
          <CardContent>
            <Field>
              <FieldLabel htmlFor="repo-memory">Notes for the agent</FieldLabel>
              <Textarea id="repo-memory" value={memory} onChange={(event) => setMemory(event.target.value)} rows={8} maxLength={8000} placeholder={"Build: npm run build\nTests: npm test\nConventions: keep API routes in src/routes"} />
              <FieldDescription>{memory.length}/8000 characters. Avoid secrets and credentials.</FieldDescription>
            </Field>
          </CardContent>
        </Card>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || !startRoles.length || !baseBranch}>
            <Save data-icon="inline-start" /> {busy ? "Saving…" : "Save project settings"}
          </Button>
        </div>
      </form>
      <TicketAutomationSettings projectId={project.id} projectName={project.name} />
    </Page>
  );
}
