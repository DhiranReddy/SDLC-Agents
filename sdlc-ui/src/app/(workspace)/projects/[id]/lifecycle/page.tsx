"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, CircleAlert, CloudUpload, HeartPulse } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, type HealthEvidence, type ReleaseEvidence } from "@/lib/api";
import { Page, PageHeader } from "../../../../components/ui";
import { useWorkspace } from "../../../../components/workspace-shell";
import DeliveryControls from "./delivery-controls";
import { ProjectSectionNav } from "../../../../components/project-section-nav";

const nowLocal = () => {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
};

function iso(value: string) {
  return new Date(value).toISOString();
}

export default function ProjectLifecyclePage() {
  const { id } = useParams<{ id: string }>();
  const { projects, user, workspaceReady } = useWorkspace();
  const project = projects.find((item) => item.id === id);
  const [releases, setReleases] = useState<ReleaseEvidence[]>([]);
  const [health, setHealth] = useState<HealthEvidence[]>([]);
  const [version, setVersion] = useState("");
  const [environment, setEnvironment] = useState("production");
  const [releaseStatus, setReleaseStatus] = useState<ReleaseEvidence["status"]>("succeeded");
  const [commitSha, setCommitSha] = useState("");
  const [deploymentUrl, setDeploymentUrl] = useState("");
  const [releasedAt, setReleasedAt] = useState(nowLocal);
  const [service, setService] = useState("");
  const [healthStatus, setHealthStatus] = useState<HealthEvidence["status"]>("healthy");
  const [summary, setSummary] = useState("");
  const [observedAt, setObservedAt] = useState(nowLocal);
  const [releaseId, setReleaseId] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [releaseResult, healthResult] = await Promise.all([api.releaseEvidence(id), api.healthEvidence(id)]);
      setReleases(releaseResult.items);
      setHealth(healthResult.items);
      setReleaseId((current) => current || releaseResult.items[0]?.id || "");
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (project) void load();
  }, [project, load]);

  if (!project) {
    return (
      <Page narrow>
        <PageHeader eyebrow="Lifecycle evidence" title={workspaceReady ? "Project not found" : "Loading project…"} />
        {workspaceReady && (
          <Button asChild variant="outline">
            <Link href="/projects">
              <ArrowLeft /> Back to projects
            </Link>
          </Button>
        )}
      </Page>
    );
  }
  const currentProject = project;

  async function submitRelease(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api.recordReleaseEvidence(currentProject.id, {
        version: version.trim(),
        environment: environment.trim(),
        status: releaseStatus,
        ...(commitSha.trim() ? { commit_sha: commitSha.trim() } : {}),
        ...(deploymentUrl.trim() ? { deployment_url: deploymentUrl.trim() } : {}),
        released_at: iso(releasedAt),
      });
      setReleases((current) => [result, ...current]);
      setReleaseId(result.id);
      setVersion("");
      toast.success("Release evidence recorded.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function submitHealth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api.recordHealthEvidence(currentProject.id, {
        ...(releaseId ? { release_id: releaseId } : {}),
        service: service.trim(),
        status: healthStatus,
        summary: summary.trim(),
        observed_at: iso(observedAt),
      });
      setHealth((current) => [result, ...current]);
      setService("");
      setSummary("");
      toast.success("Health evidence recorded.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const canWrite = user.permissions.push_branch;

  return (
    <Page>
      <PageHeader
        eyebrow="Lifecycle evidence"
        title={`${project.name} · releases and health`}
        description="Record operator-reported evidence or request approved delivery workflows. Manual records do not deploy resources or run health probes."
        actions={
          <Button asChild variant="outline">
            <Link href="/projects">
              <ArrowLeft data-icon="inline-start" /> Projects
            </Link>
          </Button>
        }
      />
      <ProjectSectionNav projectId={id} active="lifecycle" />
      {error && (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {project.repository.provider === "github" && <DeliveryControls key={project.id} projectId={project.id} canWrite={canWrite} isAdmin={user.role === "super_admin"} />}
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading evidence…</p>
      ) : (
        <div className="grid gap-5 xl:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CloudUpload className="size-4" /> Deployment releases
              </CardTitle>
              <CardDescription>Evidence is a recorded report, not a deployment action or provider verification.</CardDescription>
            </CardHeader>
            {canWrite && (
              <CardContent>
                <form onSubmit={submitRelease}>
                  <FieldGroup className="gap-3">
                    <Field>
                      <FieldLabel htmlFor="release-version">Version / release identifier</FieldLabel>
                      <Input
                        id="release-version"
                        required
                        maxLength={200}
                        value={version}
                        onChange={(event) => setVersion(event.target.value)}
                        placeholder="v2.4.1"
                      />
                    </Field>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="release-environment">Environment</FieldLabel>
                        <Input id="release-environment" required maxLength={100} value={environment} onChange={(event) => setEnvironment(event.target.value)} />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="release-status">Outcome</FieldLabel>
                        <select
                          id="release-status"
                          value={releaseStatus}
                          onChange={(event) => setReleaseStatus(event.target.value as ReleaseEvidence["status"])}
                          className="h-9 rounded-lg border bg-background px-3 text-sm"
                        >
                          <option value="succeeded">Succeeded</option>
                          <option value="failed">Failed</option>
                          <option value="rolled_back">Rolled back</option>
                        </select>
                      </Field>
                    </div>
                    <Field>
                      <FieldLabel htmlFor="release-commit">Commit SHA (optional)</FieldLabel>
                      <Input id="release-commit" value={commitSha} onChange={(event) => setCommitSha(event.target.value)} maxLength={64} />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="release-url">Deployment URL (optional)</FieldLabel>
                      <Input
                        id="release-url"
                        type="url"
                        placeholder="https://"
                        value={deploymentUrl}
                        onChange={(event) => setDeploymentUrl(event.target.value)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="released-at">Release time</FieldLabel>
                      <Input id="released-at" type="datetime-local" required value={releasedAt} onChange={(event) => setReleasedAt(event.target.value)} />
                    </Field>
                    <Button type="submit" disabled={busy}>
                      {busy ? "Recording…" : "Record release evidence"}
                    </Button>
                  </FieldGroup>
                </form>
              </CardContent>
            )}
            <CardContent className={canWrite ? "border-t pt-4" : undefined}>
              {releases.length ? (
                <ul className="space-y-3">
                  {releases.map((release) => (
                    <li key={release.id} className="rounded-lg border p-3">
                      <p className="font-medium">
                        {release.version} · {release.environment} · {release.status.replace("_", " ")}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(release.released_at).toLocaleString()} · recorded by {release.recorded_by ?? "former team member"}
                      </p>
                      {release.commit_sha && <code className="block break-all text-xs">{release.commit_sha}</code>}
                      {release.deployment_url && (
                        <a className="block truncate text-xs underline" href={release.deployment_url} target="_blank" rel="noreferrer">
                          {release.deployment_url}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No release evidence recorded.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <HeartPulse className="size-4" /> Operational health
              </CardTitle>
              <CardDescription>Record a manual observation and optionally associate it with a release.</CardDescription>
            </CardHeader>
            {canWrite && (
              <CardContent>
                <form onSubmit={submitHealth}>
                  <FieldGroup className="gap-3">
                    <Field>
                      <FieldLabel htmlFor="health-service">Service / component</FieldLabel>
                      <Input
                        id="health-service"
                        required
                        maxLength={200}
                        value={service}
                        onChange={(event) => setService(event.target.value)}
                        placeholder="checkout-api"
                      />
                    </Field>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="health-status">Observed state</FieldLabel>
                        <select
                          id="health-status"
                          value={healthStatus}
                          onChange={(event) => setHealthStatus(event.target.value as HealthEvidence["status"])}
                          className="h-9 rounded-lg border bg-background px-3 text-sm"
                        >
                          <option value="healthy">Healthy</option>
                          <option value="degraded">Degraded</option>
                          <option value="unhealthy">Unhealthy</option>
                          <option value="unknown">Unknown</option>
                        </select>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="health-release">Related release</FieldLabel>
                        <select
                          id="health-release"
                          value={releaseId}
                          onChange={(event) => setReleaseId(event.target.value)}
                          className="h-9 rounded-lg border bg-background px-3 text-sm"
                        >
                          <option value="">Not linked</option>
                          {releases.map((release) => (
                            <option key={release.id} value={release.id}>
                              {release.version} · {release.environment}
                            </option>
                          ))}
                        </select>
                      </Field>
                    </div>
                    <Field>
                      <FieldLabel htmlFor="health-summary">Observation summary</FieldLabel>
                      <Textarea
                        id="health-summary"
                        required
                        maxLength={4000}
                        rows={3}
                        value={summary}
                        onChange={(event) => setSummary(event.target.value)}
                        placeholder="Describe the signal, source and any relevant impact."
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="observed-at">Observed at</FieldLabel>
                      <Input id="observed-at" type="datetime-local" required value={observedAt} onChange={(event) => setObservedAt(event.target.value)} />
                    </Field>
                    <Button type="submit" disabled={busy}>
                      {busy ? "Recording…" : "Record health evidence"}
                    </Button>
                  </FieldGroup>
                </form>
              </CardContent>
            )}
            <CardContent className={canWrite ? "border-t pt-4" : undefined}>
              {health.length ? (
                <ul className="space-y-3">
                  {health.map((item) => (
                    <li key={item.id} className="rounded-lg border p-3">
                      <p className="font-medium">
                        {item.service} · {item.status}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(item.observed_at).toLocaleString()} · recorded by {item.recorded_by ?? "former team member"}
                        {item.release_id ? ` · release ${releases.find((release) => release.id === item.release_id)?.version ?? item.release_id}` : ""}
                      </p>
                      <p className="mt-2 whitespace-pre-wrap text-sm">{item.summary}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No health evidence recorded.</p>
              )}
            </CardContent>
          </Card>
        </div>
      )}
      {!canWrite && <p className="text-sm text-muted-foreground">Only users with project push permission can record evidence.</p>}
    </Page>
  );
}
