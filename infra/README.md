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

Runs execute repository-supplied build scripts and test suites. That code is
untrusted, so it does **not** run next to the API process on a shared PaaS host —
a malicious `postinstall` hook would then be a neighbour of the API's credentials.

Instead the worker calls the Fly Machines API to create a Firecracker microVM per
run and destroys it afterwards:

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
- [ ] GitHub App scoped to `contents:write`, `pull_requests:write`, `metadata:read` — nothing more
- [ ] Per-run token budget and wall-clock limit enforced, with an operator kill switch
- [ ] Secret scanning gates every push
- [ ] Audit log shipped off-box and retained
- [ ] Database backups with a tested restore
