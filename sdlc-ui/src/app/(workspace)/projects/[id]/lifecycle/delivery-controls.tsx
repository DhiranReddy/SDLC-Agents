"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, type DeliveryAction, type DeliveryConfig, type DeliveryInput } from "@/lib/api";

export default function DeliveryControls({ projectId, canWrite, isAdmin }: { projectId: string; canWrite: boolean; isAdmin: boolean }) {
  const [config, setConfig] = useState<DeliveryConfig | null>(null);
  const [actions, setActions] = useState<DeliveryAction[]>([]);
  const [workflow, setWorkflow] = useState("");
  const [allowedEnvironments, setAllowedEnvironments] = useState("staging, production");
  const [operation, setOperation] = useState<DeliveryInput["operation"]>("deploy");
  const [environment, setEnvironment] = useState("");
  const [version, setVersion] = useState("");
  const [commitSha, setCommitSha] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const [saved, history] = await Promise.all([api.deliveryConfig(projectId), api.deliveryActions(projectId)]);
      setConfig(saved.config);
      setActions(history.items);
      if (saved.config) {
        setWorkflow(saved.config.workflow);
        setAllowedEnvironments(saved.config.environments.join(", "));
        setEnvironment(saved.config.environments[0] ?? "");
      }
      setLoaded(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  function replace(action: DeliveryAction) {
    setActions((current) => current.map((item) => (item.id === action.id ? action : item)));
  }
  function save(event: FormEvent) {
    event.preventDefault();
    void perform(async () => {
      const result = await api.saveDeliveryConfig(projectId, {
        workflow: workflow.trim(),
        environments: allowedEnvironments
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
      });
      setConfig(result.config);
      setEnvironment(result.config.environments[0] ?? "");
      toast.success("Delivery workflow configured. No workflow was run.");
    });
  }
  function request(event: FormEvent) {
    event.preventDefault();
    void perform(async () => {
      const action = await api.requestDelivery(projectId, { operation, environment, version: version.trim(), commit_sha: commitSha.trim() });
      setActions((current) => [action, ...current]);
      toast.success("Delivery request saved; Super admin approval is required.");
    });
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Approved delivery workflows</CardTitle>
        <CardDescription>
          Dispatch deploy, rollback or health-check workflows in GitHub Actions only after explicit Super admin approval. Jobs may be billable and may change
          live systems. Use protected GitHub environments. A successful workflow is provider-reported evidence, not an independent guarantee of service health.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!loaded && !error && <p className="text-sm text-muted-foreground">Loading delivery controls…</p>}
        {loaded && isAdmin && (
          <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="delivery-workflow">Trusted workflow filename / ID</FieldLabel>
              <Input id="delivery-workflow" required value={workflow} placeholder="sdlc-delivery.yml" onChange={(event) => setWorkflow(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="delivery-environments">Allowed delivery environments</FieldLabel>
              <Input id="delivery-environments" required value={allowedEnvironments} onChange={(event) => setAllowedEnvironments(event.target.value)} />
            </Field>
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Runs from the project base branch. The workflow must implement the documented SDLC inputs, correlation run-name and commit guard.
            </p>
            <Button type="submit" disabled={busy}>
              Save workflow configuration
            </Button>
          </form>
        )}
        {loaded && !config && <p className="text-sm text-muted-foreground">No delivery workflow configured. Manual evidence below remains available.</p>}
        {config && canWrite && (
          <form onSubmit={request} className="grid gap-3 border-t pt-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="delivery-operation">Delivery operation</FieldLabel>
              <select
                id="delivery-operation"
                className="h-9 w-full min-w-0 rounded-lg border bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                value={operation}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "deploy" || value === "rollback" || value === "health_check") setOperation(value);
                }}
              >
                <option value="deploy">Deploy</option>
                <option value="rollback">Rollback</option>
                <option value="health_check">Health check</option>
              </select>
            </Field>
            <Field>
              <FieldLabel htmlFor="delivery-environment">Delivery environment</FieldLabel>
              <select
                id="delivery-environment"
                required
                className="h-9 w-full min-w-0 rounded-lg border bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                value={environment}
                onChange={(event) => setEnvironment(event.target.value)}
              >
                {config.environments.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </Field>
            <Field>
              <FieldLabel htmlFor="delivery-version">Delivery version</FieldLabel>
              <Input id="delivery-version" required maxLength={200} value={version} onChange={(event) => setVersion(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="delivery-sha">Target commit SHA</FieldLabel>
              <Input id="delivery-sha" required pattern="[0-9a-fA-F]{40}" value={commitSha} onChange={(event) => setCommitSha(event.target.value)} />
            </Field>
            <Button type="submit" disabled={busy}>
              Request delivery approval
            </Button>
          </form>
        )}
        <ul className="space-y-3">
          {actions.map((action) => (
            <li key={action.id} className="space-y-2 rounded-lg border p-3">
              <p className="font-medium">
                {action.operation.replace("_", " ")} · {action.environment} · {action.version}
              </p>
              <p className="text-sm">
                {action.status}
                {action.conclusion ? ` · ${action.conclusion}` : ""}
              </p>
              <code className="block break-all text-xs">{action.commit_sha}</code>
              {action.error && <p className="text-sm text-destructive">{action.error}</p>}
              {(action.status === "unknown" || action.status === "dispatching") && (
                <p className="text-sm">Do not redispatch. Refresh to reconcile the correlated run, or inspect GitHub Actions.</p>
              )}
              {action.provider_url && (
                <a className="block text-sm underline" href={action.provider_url} target="_blank" rel="noreferrer">
                  Open workflow run
                </a>
              )}
              <div className="flex flex-wrap gap-2">
                {isAdmin && action.status === "pending" && (
                  <>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button disabled={busy}>Review and approve workflow</Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Execute this delivery workflow?</AlertDialogTitle>
                          <AlertDialogDescription>
                            This will dispatch {action.operation} for {action.version} to {action.environment}, using commit {action.commit_sha}. It can change
                            live resources and incur charges. Workflow {action.workflow_id} runs from {action.workflow_ref}. GitHub environment protections
                            still apply. An uncertain dispatch will not be retried automatically.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Go back</AlertDialogCancel>
                          <AlertDialogAction
                            onClick={() =>
                              void perform(async () => {
                                replace(await api.approveDelivery(projectId, action.id));
                              })
                            }
                          >
                            Approve and dispatch
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                    <Button
                      disabled={busy}
                      variant="outline"
                      onClick={() =>
                        void perform(async () => {
                          replace(await api.cancelDelivery(projectId, action.id));
                        })
                      }
                    >
                      Cancel request
                    </Button>
                  </>
                )}
                {canWrite && !["pending", "completed", "cancelled"].includes(action.status) && (
                  <Button
                    disabled={busy}
                    variant="outline"
                    onClick={() =>
                      void perform(async () => {
                        replace(await api.refreshDelivery(projectId, action.id));
                      })
                    }
                  >
                    Refresh workflow status
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
