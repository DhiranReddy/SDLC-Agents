# Deployment

Two tiers, deployed separately. The split exists because the sandbox has
different isolation requirements from everything else.

## Application tier — managed PaaS

| Component | Host |
|---|---|
| Dashboard (`sdlc-ui`) | Vercel |
| API (`sdlc-admin`) | Railway or Render |
| Postgres | Neon |
| Redis | Upstash |
| Artifacts | Cloudflare R2 or S3 |

Standard twelve-factor deploys. Nothing here executes untrusted code.

## Sandbox tier — Fly Machines

**Design target, not a working driver.** The current Fly driver is an
unimplemented stub. Verified runs currently require the Docker driver and a
reachable Docker daemon on a dedicated, appropriately isolated worker host.
Staging and production reject edit-only fallback and require at least one
configured build, lint or test command. Do not select Fly for a production run.

Runs execute repository-supplied build scripts and test suites. That code is
untrusted, so it does **not** run next to the API process on a shared PaaS host —
a malicious `postinstall` hook would then be a neighbour of the API's credentials.

The planned Fly worker would call the Fly Machines API to create a Firecracker
microVM per run and destroy it afterwards:

```
POST   /v1/apps/{app}/machines                  create + start
POST   /v1/apps/{app}/machines/{id}/exec        run a command
DELETE /v1/apps/{app}/machines/{id}?force=true  destroy
```

Constraints that must hold for every machine:

- `restart.policy = "no"` — a crashed run must not silently restart
- `auto_destroy = true` — defence against leaked machines
- `services = []` — no inbound listeners
- no outbound egress by default; when a run needs it, route through an
  allowlisting proxy rather than opening the machine to the internet
- no GitHub token, Anthropic key, or database URL in the machine's environment

The host performs the clone and the push. The sandbox only ever sees a working
tree, which is what keeps credentials out of reach of repository code.

If the workload later outgrows Fly, `SandboxDriver` is the only seam that changes —
an ECS Fargate implementation slots in behind the same interface.

## Delivery and operations

The project lifecycle UI and authenticated evidence APIs record externally
reported releases, deployments, rollbacks and health observations. Separately,
the approved delivery integration dispatches a repository-owned GitHub Actions
workflow for `deploy`, `rollback` or `health_check`, and refreshes its correlated
provider run. It does not contain cloud-specific provisioning or deployment code.
A reported workflow success is not independently verified production health.

### Configure approved delivery

1. Copy [the workflow example](./sdlc-delivery.example.yml) into the target
   repository's `.github/workflows/sdlc-delivery.yml`. It is an example, not an
   automatically installed workflow.
2. Implement that repository's `.sdlc/delivery.sh` adapter. It receives operation,
   environment, version and immutable target SHA as quoted arguments. It must
   execute the real deployment/rollback or live health check and exit nonzero on
   failure. The example intentionally fails until this adapter exists.
3. Configure GitHub environments with required reviewers, trusted deployment
   branches and least-privilege cloud credentials/OIDC. The API does not create
   these protections. Keep workflow changes protected and review all adapter code.
4. On the project's lifecycle page, a Super admin saves the workflow filename/ID
   and allowed environment names. The connected GitHub OAuth account needs repo
   access and permission to dispatch Actions (fine-grained credentials need
   Actions write access).
5. Request the operation, environment, version and full 40-character target SHA.
   The commit must already be on the project's base-branch history, including
   older commits for rollback. Request creation performs read-only provider calls.
6. A Super admin reviews the exact request and selects **Approve and dispatch**.
   This may incur Actions/cloud charges and change live resources. The trusted
   workflow runs from the project base branch, not the agent's feature branch.
7. Refresh workflow status or open the linked GitHub run. GitHub environment
   approval is separate from application approval.

The workflow contract requires the six `sdlc_*` inputs in the example, the exact
`run-name: SDLC ${{ inputs.sdlc_action_id }}`, and the workflow-revision guard.
Input values must not be interpolated into shell source. The example passes them
through environment variables and quoted arguments, checks out the pinned target
commit without persisted Git credentials, and serializes jobs per environment.
Adapt OIDC permissions and cloud commands to your own provider; do not copy
secrets into SDLC Agent or the example.

Configuration/base-branch changes invalidate pending approvals. Each request can
be dispatched only once, including concurrent approval attempts. Definitive
provider rejection is recorded as cancelled with `dispatch_rejected`. Network
failures, missing run IDs or crashes leave an uncertain request; no automatic
retry is attempted, and further delivery to that environment is blocked.
Refresh can reconcile a uniquely correlated run among the latest 100 results.
If no correlated run can be found, an operator must investigate Actions and
reconcile the stored request before proceeding; never blindly redispatch.

The client uses GitHub REST API version `2026-03-10`, whose workflow-dispatch
response includes the run ID. Earlier/ambiguous responses fail closed rather
than guessing the latest run. Azure Repos delivery and scheduled probes are not
implemented; Azure PR review updates remain supported.

## Secrets

| Secret | Held by | Never reaches |
|---|---|---|
| `GITHUB_APP_PRIVATE_KEY` | API + worker | sandbox |
| `ANTHROPIC_API_KEY` | worker | sandbox |
| `DATABASE_URL` | API + worker | sandbox |
| `FLY_API_TOKEN` | worker | sandbox |

## Pre-production checklist

- [ ] `ENVIRONMENT` is not `development` (the dev auth stub fails closed, but do not rely on that alone)
- [ ] Branch protection on every onboarded repo's default branch
- [ ] Repository credentials use least privilege; enable Actions write only where approved delivery dispatch is required
- [ ] Per-run token budget and wall-clock limit enforced, with an operator kill switch
- [ ] Secret scanning gates every push
- [ ] Audit log shipped off-box and retained
- [ ] Database backups with a tested restore
