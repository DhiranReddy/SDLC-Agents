# SDLC Agent — Backend (`sdlc-admin`)

_API, job worker, AI agents and MCP servers behind the SDLC Agent web app_

Team overview · December 2026

## What is `sdlc-admin`?

`sdlc-admin` is the backend of SDLC Agent. It signs people in, keeps teams, roles, projects and chats in PostgreSQL, talks to GitHub, Azure DevOps, optional Jira/Azure Boards integrations and AI models, and runs isolated **work runs** that turn direct requests or tickets into verified feature branches. The web app (`sdlc-ui`) is one client; any MCP client (VS Code, Claude Desktop…) can use the same tools at `POST /mcp`.

In one line: **REST + SSE API → chat agent with platform tools → background fix run (clone → AI fix in a sandbox → independent verification → push) → notifications → pull request on request.**

## How it's built

- **Runtime:** Node.js 22+, TypeScript (ESM), **Fastify 5** with Zod schemas that validate, serialise and document every route (Swagger UI at `/docs` outside production).
- **Data:** one **PostgreSQL** database. Numbered SQL migrations in `migrations/` are applied automatically at startup (advisory-locked, recorded in `schema_migrations`).
- **AI:** a provider layer over **Anthropic** (default), **Azure OpenAI**, **NVIDIA**, **Hugging Face Inference Providers** and per-user **GitHub Copilot**. The conversation is kept in Anthropic's format and translated at the edge, so chat history and work runs work the same with every provider.
- **Tools:** agents act only through **MCP** servers built with `@modelcontextprotocol/sdk`, connected in-process over an in-memory transport.
- **Jobs:** a Postgres job queue (`FOR UPDATE SKIP LOCKED`) with retries, exponential backoff, heartbeats, dead letters and crash recovery. The worker runs inside the API process (`worker.enabled`) or standalone (`npm run worker`).
- **Sandbox:** one Docker container per fix run (read-only root, all capabilities dropped, CPU/memory/PID limits, no credentials). If Docker is unreachable, runs fall back to **edit-only** mode (configurable).

## Source layout

| Path                                                  | What lives there                                                                                                      |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`, `src/worker.ts`                        | App wiring (routes, CORS, security headers, Swagger, startup checks) and the standalone worker                        |
| `src/config.ts`                                       | Settings schema; loads `../config/config.yaml` (`section.key` → `SECTION_KEY`), environment variables win             |
| `src/routes/`                                         | REST routes: auth, connections, projects, chat, runs, team, notifications, usage, mcp-servers, webhooks, health, mcp  |
| `src/auth/`                                           | Google / GitHub OIDC-OAuth with PKCE, email + password, JWT access tokens, rotating refresh sessions, role middleware |
| `src/team/`                                           | Teams (multi-team membership), members, invites, audit log, activity monitoring                                       |
| `src/connections/`                                    | OAuth connections to GitHub, Azure DevOps and Atlassian; encrypted tokens with auto-refresh                           |
| `src/projects.ts`, `src/scm/`, `src/tickets/`         | Project onboarding, GitHub / Azure Repos REST clients, Jira / Azure Boards clients                                    |
| `src/lifecycle/`, `src/routes/lifecycle.ts`           | Approval-gated PR follow-ups and ticket sync; audited release and health evidence                                     |
| `src/chat/`                                           | Chat sessions, system prompt, streaming, plans, attachments, model and tool options                                   |
| `src/agent/`                                          | Agent loop, model providers, MCP toolbox, `servers/platform.ts` (20 tools) and `servers/fix.ts` (14 tools)            |
| `src/runs/`                                           | Fix run service, pipeline, workspace (host clone + sandbox), events, guardrails                                       |
| `src/sandbox/`                                        | `SandboxDriver` interface, Docker driver, Fly Machines stub                                                           |
| `src/notifications/`, `src/mail/`                     | Slack / Teams / Telegram / Outlook / Gmail senders, connection flows and transactional mail                           |
| `src/jobs/`, `src/maintenance/`, `src/observability/` | Queue, recovery, retention sweeps, safe structured logging, Prometheus metrics and optional OTLP tracing             |
| `migrations/`                                         | Numbered schema migrations, including lifecycle release and health evidence                                           |
| `tests/`                                              | node:test suites mirroring `src/`                                                                                     |

## Local setup

### Prerequisites

Node.js 22+, PostgreSQL 15+, Git, and optionally Docker Desktop / Rancher Desktop (dockerd) for the fix sandbox. See the [root README](../README.md#local-setup-from-scratch) for registering the OAuth apps.

### Steps

```powershell
cd SDLC-Agent
npm install                                   # installs both workspaces
# 1. create an empty database, e.g. sdlc-bugfixing-agent
# 2. create config/config.yaml with at least the database and security sections (below)
npm run dev --workspace sdlc-admin            # http://localhost:8000, Swagger at /docs
```

Startup applies pending migrations, starts the job worker and refuses to start while `database` or `security` still hold `<placeholders>`. Check it with `GET http://localhost:8000/health` and `GET /auth/providers`.

### Scripts

| Script                                                 | What it does                                                                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                          | Watch mode (`tsx watch --use-system-ca src/main.ts`); restarts on every source change, so don't edit files while a fix run is in progress |
| `npm run worker`                                       | Standalone job worker (set `worker.enabled: false` on the API then)                                                                       |
| `npm run migrate`                                      | Apply pending migrations without starting the API                                                                                         |
| `npm run build` / `npm start` / `npm run start:worker` | Compile to `dist/` and run the compiled API / worker                                                                                      |
| `npm test`                                             | All backend tests (needs the configured database)                                                                                         |
| `npm run typecheck` / `npm run lint`                   | `tsc` over source and tests / ESLint                                                                                                      |
| `npm run rotate-keys [-- --dry-run]`                   | Re-encrypt stored secrets after an encryption key rotation                                                                                |
| `npm run e2e:seed`                                     | Seed the end-to-end test user, project and integration                                                                                    |

`--use-system-ca` makes Node trust the operating system's certificate store, which corporate HTTPS-inspection proxies need.

## Configuration

Settings come from `config/config.yaml` at the repository root (git-ignored); `<section>.<key>` becomes the setting `SECTION_KEY`, and a real environment variable with that name overrides the file. `SECRETS_FILE` points to another file. Values written as `<placeholder>` count as "not configured".

### Required

| Key                                             | Purpose                                                                                                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `database.host / port / name / user / password` | PostgreSQL connection (or `DATABASE_URL`)                                                                                                                                 |
| `security.encryption_key`                       | 32 random bytes, base64. AES-256-GCM key for stored OAuth tokens, notification targets and MCP headers. **Changing it makes stored tokens unreadable** (use key rotation) |
| `security.jwt_secret`                           | 48 random bytes, base64. Signs access tokens; changing it signs everyone out                                                                                              |

### Sign-in and integrations (optional; each enables one feature)

| Section                         | Keys                                                                | Enables                                                              |
| ------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `google`                        | `client_id`, `client_secret`                                        | "Continue with Google"                                               |
| `github_oauth`                  | `client_id`, `client_secret`                                        | "Continue with GitHub", repository listing, clone and push           |
| `github_app`                    | `id`, `slug`, `private_key`                                         | Team installation access with short-lived repository-scoped tokens; OAuth sign-in remains available |
| `azure_devops_oauth`            | `client_id`, `client_secret`, `tenant_id` (default `organizations`) | Azure Repos and Azure Boards                                         |
| `atlassian_oauth`               | `client_id`, `client_secret`                                        | Jira Cloud tickets and comments                                      |
| `gmail`                         | `client_id`, `client_secret`, `refresh_token`, `sender`             | Email via the Gmail API (scope `gmail.send`)                         |
| `outlook`                       | `tenant_id`, `client_id`, `client_secret`, `sender`                 | Email via Microsoft Graph `Mail.Send`                                |
| `resend`                     | `api_key`, `from_email`                                             | Email over Resend SMTP; use a verified sending domain                |
| `mail.provider`              | `outlook` / `gmail` / `resend` / `log`                              | Unset picks the first fully configured sender, else emails are only logged |
| `notifications.email_requester` | default `true`                                                      | Email the person who started a fix at every stage                    |
| `webhooks`                      | `github_secret`, `azure_devops_secret`, `jira_secret`                | PR lifecycle and authenticated ticket-trigger proposals               |

For Resend SMTP, create an API key and verify the domain used for the sender address in Resend. Add the values
to the git-ignored `config/config.yaml`, or set them in `.env`:

```yaml
mail:
  provider: resend
resend:
  api_key: <your-resend-api-key>
  from_email: "SDLC Agent <notifications@your-verified-domain.example>"
```

Environment equivalents are `MAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `RESEND_FROM_EMAIL`.
The app connects to `smtp.resend.com` on port `465` with implicit TLS and authenticates as `resend`;
the API key is used only as the SMTP password. This provider sends account verification, password reset,
and requester notification email. Resend is also available as an email destination on the Integrations page;
those recipient destinations use the same configured key and sender address. Keep the key in local ignored
config or a secret store, never in chat or commits.

### AI models

| Section                          | Keys                                                                                 | Notes                                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anthropic`                      | `api_key`, `model` (default `claude-opus-5`), `chat_models`, `max_output_tokens`     | Users can connect their own encrypted Anthropic API key from the chat model picker; active models are loaded for that account. Claude.ai subscriptions do not include API access |
| `azure_openai`                   | `endpoint`, `api_key`, `api_version`, `deployments`, `max_output_tokens`             | Each deployment appears as `azure:<deployment>`                                                                                                                                  |
| `openai_compatible`              | `name`, `base_url`, `api_key`, `models`, `temperature`, `top_p`, `max_output_tokens` | NVIDIA `https://integrate.api.nvidia.com/v1`; models appear as `oc:<model>`                                                                                                    |
| `huggingface`                    | `base_url`, `api_key`, `models`, `max_output_tokens`                                 | Hugging Face Inference Providers defaults to `https://router.huggingface.co/v1`; models appear as `hf:<model>`                                                                 |
| Existing GitHub OAuth connection | —                                                                                    | Users can connect GitHub Copilot from the model picker; the SDK lists models available to that account                                                                           |
| `agent`                          | `chat_model`, `fix_model`                                                            | Defaults for chat and fix runs (any picker id); both default to `anthropic.model`                                                                                                |

NVIDIA and Hugging Face settings are independent, so configure both to offer both
providers in the chat model picker. The selected `oc:` or `hf:` model determines
which endpoint and API key are used. Models must support streamed chat
completions and tool calling. Changing a model, key or URL only needs a config
edit and an API restart.

### Fix runs and sandbox

| Key                                                                          | Default                           | Purpose                                                                                                                             |
| ---------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox.driver`                                                             | `docker`                          | `docker` or `fly` (Fly Machines: not implemented yet)                                                                               |
| `sandbox.fallback`                                                           | `edit_only`                       | When Docker is unreachable: `edit_only` still fixes and pushes, marked **not verified** (nothing is executed); `fail` stops the run |
| `sandbox.network`                                                            | `open`                            | `open` lets installs download dependencies; `none` blocks all traffic                                                               |
| `sandbox.cpu_limit` / `memory_mb` / `disk_mb` / `command_timeout_seconds`    | `2` / `4096` / `8192` / `900`     | Container limits                                                                                                                    |
| `run.branch_prefix_bug` / `run.branch_prefix_feature`                        | `bugfix` / `feature`              | Branch names `bugfix/SCRUM-2` (Bug, Defect, Incident) or `feature/SCRUM-2`                                                          |
| `run.max_tokens` / `max_wall_seconds` / `max_tool_calls` / `max_agent_steps` | `2000000` / `3600` / `300` / `80` | Per-run caps                                                                                                                        |
| `run.max_attempts` / `max_per_user_per_day`                                  | `3` / `25`                        | Fix attempts after failed verification; daily runs per user                                                                         |
| `worker.enabled` / `concurrency` / `lease_seconds`                           | `true` / `2` / `180`              | In-process worker and heartbeat lease                                                                                               |
| `workspace.dir`                                                              | OS temp                           | Where runs clone repositories (deleted afterwards)                                                                                  |

The run detail page streams sandbox stdout/stderr over the existing run-event stream and lists file paths as they are created, updated or deleted. Streamed output is capped per run and redacts common credential patterns; file contents are not streamed.

### Server, sessions and operations

| Key                                                                             | Default                                                             | Purpose                                                                                                                                                     |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment`                                                                   | `development`                                                       | `development` / `staging` / `production`; dev login and `/docs` only outside production                                                                     |
| `api.host` / `api.port` / `api.body_limit_kb`                                   | `0.0.0.0` / `8000` / `1024`                                         | Listener and default body limit                                                                                                                             |
| `app.public_url`                                                                | `http://localhost:8000`                                             | Public API URL; OAuth callbacks are built from it                                                                                                           |
| `app.frontend_url`                                                              | `http://localhost:3000`                                             | Where browsers land after sign-in and email links                                                                                                           |
| `cors.origins`                                                                  | `http://localhost:3000`                                             | UI origins allowed to call the API. In development `localhost`/`127.0.0.1` ports 3000–3009 are always allowed; in production origins must be explicit https |
| `session.access_ttl_minutes` / `refresh_idle_days` / `refresh_max_days`         | `15` / `7` / `30`                                                   | JWT and refresh-cookie lifetimes                                                                                                                            |
| `metrics.token` / `metrics.worker_port`                                         | —                                                                   | Bearer token for `/metrics` and `/ops/*`; optional worker metrics port                                                                                      |
| `job.max_attempts` / `backoff_base_seconds` / `backoff_max_seconds`             | `3` / `30` / `3600`                                                 | Job retries; exhausted jobs become dead letters                                                                                                             |
| `maintenance.interval_minutes`, `retention.*`                                   | `60`; run events `90` d, unsent attachments `24` h, done jobs `7` d | Retention sweeps                                                                                                                                            |
| `storage.driver` / `local_dir` / `azure_container_sas_url`                      | `local` / `./data/attachments`                                      | Chat attachment storage                                                                                                                                     |
| `usage.prices`                                                                  | —                                                                   | JSON USD per million tokens for cost estimates                                                                                                              |
| `security.previous_encryption_keys`, `security.encryption_key_vault_secret_uri` | —                                                                   | Key rotation; load the key from Azure Key Vault                                                                                                             |

## Production deployment on Render

For Render backend deployments, connect `DhiranReddy/SDLC-Agents`, select branch `main`,
and use the Blueprint file [`sdlc-admin/render.yaml`](render.yaml). Leave the service's
Root Directory empty: the build and start commands run from the repository root so
npm can resolve both workspace manifests. The Blueprint deploys the backend API and
embedded worker only; the frontend is deployed separately.

Keep credentials in the Git-ignored [`sdlc-admin/.env`](.env), then import them privately
through Render's **Environment > Add from .env**, or supply the Blueprint's prompted
values. The file contains credentials and required integration settings, not duplicated
host, port or logging settings. Runtime settings belong in `render.yaml`. Never commit
the private `.env` or [`config/config.yaml`](../config/config.yaml), and never put backend
secrets in frontend `NEXT_PUBLIC_*` variables.

Replace the `CORS_ORIGINS` placeholder with **one exact HTTPS frontend origin**, for
example `https://app.example.com`, without a trailing slash, page path, wildcard or
comma-separated list. The Blueprint start command uses that same value for
`APP_FRONTEND_URL`, which the backend needs for sign-in redirects and email links.
There is no separate frontend URL to maintain in the private `.env`. In production,
no localhost origins are added to the configured allowlist. CORS controls browser
access; API authentication and role checks still apply.

Deployment settings (environment variable, or `<section>.<key>` in `config.yaml`;
Render receives environment variables directly):

| Setting | Purpose / location |
| --- | --- |
| `DATABASE_URL` | Private `.env` / Render secret; the existing Render PostgreSQL connection |
| `SECURITY_ENCRYPTION_KEY`, `SECURITY_JWT_SECRET` | Private `.env` / Render secrets; preserve the encryption key when restoring stored credentials |
| `CORS_ORIGINS` | Private `.env` / Render environment; the single allowed frontend HTTPS origin |
| `APP_FRONTEND_URL` | Derived from `CORS_ORIGINS` by the Blueprint start command |
| `APP_PUBLIC_URL` | Derived from `RENDER_EXTERNAL_URL`; set explicitly in Render only when using a custom public API domain |
| `GOOGLE_*`, `GITHUB_OAUTH_*`, `ATLASSIAN_OAUTH_*` | Private `.env` / Render secrets; configured OAuth client IDs and secrets |
| `OPENAI_COMPATIBLE_*`, `HUGGINGFACE_*`, `AGENT_CHAT_MODEL`, `AGENT_FIX_MODEL` | Private `.env` / Render environment; independent NVIDIA and Hugging Face credentials, endpoints, models and defaults |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Private `.env` / Render environment; SMTP credentials and verified sender |
| `ENVIRONMENT`, `DEV_LOGIN_ENABLED`, `SESSION_COOKIE_SAMESITE` | Blueprint sets `production`, `false`, and `none` for separate frontend/API sites |
| `NODE_VERSION`, `LOG_LEVEL`, `API_HOST`, `API_PORT`, `PORT` | Blueprint runtime settings; do not duplicate them in the private `.env` |
| `WORKER_ENABLED`, `WORKER_CONCURRENCY` | Blueprint runs the worker inside the API, with concurrency `1` |
| `WORKSPACE_DIR`, `STORAGE_LOCAL_DIR` | Blueprint stores workspaces and attachments under the persistent `/var/data` disk |
| `SANDBOX_DRIVER`, `SANDBOX_FALLBACK` | Blueprint uses Docker with `edit_only` fallback; Render has no Docker daemon |
| `MAIL_PROVIDER`, `LANGSMITH_TRACING` | Blueprint selects Resend and disables optional tracing |

For a manually created Node web service, use the same commands and runtime settings
as the Blueprint, including its URL assignments:

```sh
# Build Command (repository root)
npm ci --workspace sdlc-admin --include-workspace-root --include=dev --no-audit --no-fund && npm run build --workspace sdlc-admin

# Start Command (repository root)
APP_FRONTEND_URL="$CORS_ORIGINS" APP_PUBLIC_URL="${APP_PUBLIC_URL:-$RENDER_EXTERNAL_URL}" npm run start --workspace sdlc-admin
```

Use **Singapore**, one paid service instance and a **10 GB persistent disk mounted at
`/var/data`**, as configured in the Blueprint. Review Render's service and disk costs
before deployment. Disk-backed services have deployment downtime and cannot share
their disk with another instance. Without persistent storage, attachments and local
workspaces are lost on redeploy.

### Render PostgreSQL

Create the database with **New > PostgreSQL** if it does not already exist. Use an
underscore-based database name such as `sdlc_bugfixing_agent`, not a hyphenated name,
and choose the same Singapore region as the API. The current database uses PostgreSQL
18; the project requires 15+, but CI currently validates PostgreSQL 17.
The Blueprint reuses the existing database and does not create another one.

- **Internal URL:** use it for the Render API in the same account and region. The
  private `.env` includes `?sslmode=require&uselibpqcompat=true` to encrypt the
  connection using Render's self-signed internal certificate. This mode does not
  verify the certificate chain; internal certificates do not support `verify-full`.
- **External URL:** use the full public hostname from your Windows computer or
  database administration tool, with `?sslmode=verify-full` for certificate and
  hostname verification. Do not use the short internal hostname from your computer.
- Keep URLs and passwords private. Restrict external access to trusted administration
  IP addresses and configure backups. Free Render databases expire after 30 days
  and are not suitable for production.

API startup applies pending [schema migrations](migrations/) automatically under an
advisory lock. These migrations create/update the schema; they **do not transfer local
users, teams, chats or OAuth connections**. To retain existing data, restore a backup
into the empty Render database before starting the new API, and keep the existing
encryption key. Never run test resets or E2E seeding against the production database.

### Finish deployment

Update OAuth providers' registered callbacks to the API's actual public URL:
`/auth/google/callback`, `/auth/github/callback`, `/connections/github/callback`
and `/connections/atlassian/callback`, as applicable. Set the frontend's build-time
`NEXT_PUBLIC_API_URL` to that API URL and redeploy the frontend. Re-import changed
private environment values into Render and redeploy the API; editing the local
`.env` alone does not change the running Render service.

`/health` should return `status: ok` and `database: ok`. Production intentionally
disables development login and hides `/docs`. Verify your Resend sender domain
before sending account or invitation emails. Rotate credentials previously shared
in chat before production.

Render's initial deployment can edit and publish fixes when role and project policy
allow, but **cannot run Docker sandbox build/tests or workspace previews**. Edit-only
fixes are marked **not verified**; policies requiring verification still apply.
Full isolated verification needs a Docker-capable host. The Fly driver is currently
a stub, not a working replacement. Do not execute untrusted project commands inside
the API host as a workaround.

References: [Render Blueprints](https://render.com/docs/blueprint-spec),
[PostgreSQL connections](https://render.com/docs/postgresql-creating-connecting),
[persistent disks](https://render.com/docs/disks).

## Roles and permissions

A user can belong to several teams (`team_memberships`). `auth_sessions.active_org_id` selects the current team per sign-in session; `users.org_id` is the account's home reference, not its authorization context. Every request resolves active membership in the session's team, and routes and MCP tools check that role. Every account also has `account_role: admin_user` and may create a team, regardless of its role elsewhere. Its private personal workspace displays **Admin user**, not a global Super admin role.

| Permission set (`src/models.ts`) | Roles                           | Used for                                                                                          |
| -------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------- |
| `adminRoles`                     | Super admin                     | Team management, onboarding, ticket systems, notification channels, MCP servers, budget, activity |
| `memberRoles`                    | All three                       | Chat, tickets, starting work runs (contributors' changes stop at `prepared`)                      |
| `pushRoles`                      | Super admin, Solution developer | Pushing feature branches, including `POST /runs/:id/push`                                         |
| `pullRequestRoles`               | Super admin                     | Raising and closing pull requests                                                                 |

Rules: the team always keeps one active Super admin; nobody changes their own role or removes themselves. Any account may create a new team and becomes its Super admin, without changing its roles or other sessions elsewhere. Personal workspaces cannot be joined by invitation or deleted as teams. Google Workspace domains never grant membership. Deleting a team first moves affected members (with their GitHub/Jira connections) to another team or their personal workspace.

Chat reads require active membership in the selected team: members read their own conversations; Super admins can also read teammates' conversations and sent attachments. Only the owner may send, pin, delete, upload/remove attachments or decide plans. Audit and activity are restricted to the selected team's Super admins. Team session reports start at first authenticated use in that team, with bounded approximate active time; account-wide session history is never substituted.

Migration `0026_personal_workspaces_and_session_teams.sql` adds a new private home for existing accounts without moving/deleting existing team data or memberships. Existing sessions keep their selected team; new sign-ins start in the personal workspace. Review legacy automatic domain memberships explicitly. Historical sessions without team-attributed activity are omitted from team session reports.

## APIs overview

All routes except sign-in, invite lookup, webhooks and health need `Authorization: Bearer <access token>`. Full request and response schemas: **Swagger UI at http://localhost:8000/docs**.

### Auth and session

| Method & path                                                                         | Who              | Purpose                                                                          |
| ------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------- |
| `GET /auth/providers`                                                                 | Public           | Which sign-in methods are configured                                             |
| `GET /auth/google/login` · `/callback`                                                | Public           | Google sign-in (account and personal team are created on first sign-in)          |
| `GET /auth/github/login` · `/callback`                                                | Public           | GitHub sign-in; also connects GitHub for repository access                       |
| `POST /auth/signup` · `/auth/login`                                                   | Public           | Email + password (scrypt, rate-limited)                                          |
| `POST /auth/verify-email` · `/resend`, `/auth/password/forgot` · `/reset` · `/change` | Public / user    | Email verification and passwords                                                 |
| `POST /auth/refresh` · `/logout` · `/logout-all`                                      | User             | Rotate the access token (httpOnly refresh cookie); sign out                      |
| `GET /auth/me`                                                                        | User             | Profile, current team, `role`, `role_label`, `permissions`, `teams`, connections |
| `GET` · `PATCH /auth/onboarding`                                                      | User             | Resume account setup, save the current step, or complete personal-only setup |
| `POST /auth/dev-login`                                                                | Development only | Access token without an OAuth provider (for Swagger)                             |

### Teams, members and activity

| Method & path                                             | Who           | Purpose                                                                              |
| --------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------ |
| `GET /teams`                                              | User          | Teams you belong to, with your role in each                                          |
| `GET /teams/invitations`                                  | Verified user | Your pending, unexpired incoming invitations across all teams; no email link required |
| `POST /teams/invitations/:id/accept` · `POST /teams/invitations/:id/decline` | Verified recipient | Accept joins and selects the team for this session; decline grants no membership and leaves the current team unchanged |
| `POST /teams`                                             | User          | Create a team (you become its Super admin; this session selects it)                 |
| `GET /teams/personal-projects` · `POST /teams/personal-projects/enable` | User / target team Super admin | Explicitly enable selected own personal repositories in a new team after provider access checks |
| `POST /teams/switch`                                      | User          | Switch your current team                                                             |
| `PATCH /team` · `DELETE /team`                            | Super admin   | Rename / delete the current team (`confirm_name` required)                           |
| `GET /team/members`                                       | User          | Members of the current team                                                          |
| `PATCH /team/members/:id` · `DELETE /team/members/:id`    | Super admin   | Change role, deactivate / reactivate, remove                                         |
| `POST /team/invites` · `GET` · `DELETE /team/invites/:id` | Super admin   | Invite by email (emailed when a mail sender is configured; link also returned)       |
| `GET /team/invites/lookup` · `POST /team/invites/accept`  | Public / user | Accept page: joining adds the team and makes it current                              |
| `GET /team/audit`                                         | Super admin   | Audit log, filter by action category and actor                                       |
| `GET /team/activity`                                      | Super admin   | Team health (runs, success rate, run time, tokens, failures) and per-member activity |
| `GET /team/activity/sessions` · `/prompts`                | Super admin   | Team-attributed session activity and prompts sent in this team                       |

Team roles are independent: a Contributor in one team can create another as its Superadmin. `POST /teams` accepts a client `request_id` and invitation rows for retry-safe team creation. The creator is always Superadmin; invitees must accept an email-matched invitation. Private workspaces cannot be joined or expose shared-team audit trails. Enabling personal projects does not copy chats, ticket history or private ticket integrations.

The Team page lists all of the account's teams and incoming invitations, including when its current role is Contributor or its current workspace is personal. In-app responses require the account's current verified email to match the invitation; knowing another invitation's ID grants no access. Accept and decline serialize on the invitation, so only one outcome can be recorded. Declined invitations cannot be accepted using an old email link; a Super admin can send a new invitation. Apply migrations `0032_incoming_team_invitations.sql` and `0033_declined_invitation_reinvite.sql` before serving the updated API.

### Connections, projects and optional tickets

| Method & path                                                    | Who                | Purpose                                                          |
| ---------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------- |
| `GET /connections` · `DELETE /connections/:provider`             | User               | Your GitHub / Azure DevOps / Atlassian connections               |
| `GET /connections/:provider/authorize` · `/callback`             | User               | OAuth connect (tokens stored encrypted, refreshed automatically) |
| `GET /connections/:provider/repositories` · `/branches`          | Super admin        | Repositories and branches for the onboarding picker              |
| `GET /connections/atlassian/projects`                           | Super admin        | Paginated Jira project discovery across the current user's authorized OAuth sites |
| `GET/PUT/DELETE /connections/github-app`                        | Super admin        | Inspect, associate or disconnect the team's GitHub App installation |
| `POST /user-project-onboarding` · `GET /list-onboarded-projects` | Super admin / user | Onboard a repository; list the team's projects                   |
| `POST /project-ticket-integration`                               | Super admin        | Link a project to Jira or Azure Boards                           |
| `GET /ticket-details`                                            | User               | Fetch and store a ticket's full details                          |

### Chat

| Method & path                                                                  | Who         | Purpose                                                                                                      |
| ------------------------------------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------ |
| `POST /chat/sessions` · `GET /chat/sessions` · `DELETE /chat/sessions/:id`     | Member      | Open (with greeting), list and delete chats                                                                  |
| `GET /chat/sessions/:id/messages`                                              | Member      | Messages of a chat                                                                                           |
| `POST /chat/sessions/:id/messages` · `/messages/stream`                        | Member      | Send a message; the streaming variant returns SSE (`user`, `delta`, `tool`, `plan`, `done`, `error`)         |
| `GET /chat/sessions/:id/stream`                                                | Member      | Live run progress and new messages (SSE)                                                                     |
| `POST /chat/sessions/:id/attachments` · `GET` · `DELETE /chat/attachments/:id` | Member      | Images and text files, up to 5 MB each                                                                       |
| `POST /chat/sessions/:id/plans/:message_id/decision`                           | Member      | Approve or request changes to a proposed plan                                                                |
| `GET /chat/options`                                                            | Member      | Models and tool groups available in chat                                                                     |
| `PATCH /projects/:project_id/settings`                                         | Super admin | Set the project base branch, fix limits, protected paths, allowed action roles and curated repository memory |

Ticket references are case-insensitive. With a connected Jira key, `SCRUM-5`, `scrum 5` and
`please fix scrum 5` resolve to the same issue before project routing and live lookup.
`ticket 5` / `issue number 5` use the focused project's integration; without a focus, multiple matching
projects require clarification. Multiple distinct ticket references are refused rather than choosing the first.
Ordinary prose such as `upgrade version 5` is not inferred as a ticket. Title-only requests need an issue ID;
this is reference normalization, not ticket-title search.

### Fix runs

| Method & path                                          | Who                             | Purpose                                                                                                     |
| ------------------------------------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /runs` · `GET /runs/:id` · `GET /runs/:id/events` | Member                          | Dashboard, detail (who requested / pushed / raised / closed) and timeline                                   |
| `GET /runs/:id/events/stream`                          | Member                          | Authenticated, resumable SSE stream of run activity                                                         |
| `GET /runs/:id/diff`                                   | Member                          | Bounded redacted file/line review snapshot; no remote reads                                                  |
| `GET /runs/:id/review` · `POST /runs/:id/review`         | Member / eligible team reviewer | Read review history; approve or request changes for the exact saved/published revision |
| `GET /recovery/runs` · `GET /runs/:id/recovery`          | Super admin                     | Team-scoped queue diagnostics and retained job/recovery history                                              |
| `POST /runs/:id/recover`                               | Super admin                     | Explicitly stop abandoned work with expired leases, without replay or remote writes                         |
| `POST /runs`                                           | Member                          | Start a fix (the chat agent uses the same operation)                                                        |
| `POST /runs/:id/cancel`                                | Member (contributors: own runs) | Cancel a run in progress                                                                                    |
| `POST /runs/:id/push`                                  | Super admin, Solution developer | Push a **prepared** team fix after revision-specific approval, without running the AI again                 |
| `POST /runs/:id/pull-request`                          | Super admin                     | Raise the PR into the base branch after explicit confirmation on the run page or chat approval card         |
| `POST /runs/:id/close-pull-request`                    | Super admin                     | Close / abandon a PR SDLC Agent raised, without merging (branch kept)                                       |
| `GET /runs/:id/review-feedback`                        | Member                          | Read current GitHub review summaries/inline comments or Azure Repos PR threads                              |
| `POST /runs/:id/follow-up`                             | Member                          | Start a new fix using current PR review feedback and the original request (requires `{ "approved": true }`) |
| `POST /runs/:id/ticket-sync`                           | Super admin, Solution developer | Post an approved ticket comment and/or status transition (requires `{ "approved": true }`)                  |

Review feedback is read-only until a member explicitly starts a follow-up. By default this prepares a separate branch. With `update_existing: true`, users with push permission approve appending verified commits to the original same-repository PR branch; a working sandbox, current permission and unchanged PR head are required, and history is never rewritten. No replies are posted to reviewers. Ticket comment/status synchronization performs external writes only when explicitly requested with `approved: true`; Jira status names must match an available transition, while Azure Boards updates `System.State`. These operations are audited.

Superadmin and Solution developer runs automatically push ticket-named branches when checks and project push policy allow, without a separate pre-push review. Contributor runs stop for a Developer/Superadmin to approve the exact prepared revision and explicitly push. Completed pushes automatically persist `data.pull_request` choices on the assistant message: **Create PR** opens the provider's form in a new tab; **Create PR for me** is Superadmin-only and requires review plus explicit confirmation. No PR is created merely by preparing these choices, and nothing is automatically merged. Changed revisions invalidate previous decisions. Requesting changes requires a comment and permits a confirmed new run retaining the original request/model and reviewer guidance; it does not overwrite the old branch or PR. Personal-only work does not require shared-team approval.

`POST /runs/:id/pull-request` optionally accepts `{ "approval": { "approved": true, "revision": "<published review revision>", "branch": "<published branch>" } }`. Confirmed chat creation records the published revision's review in the PR transaction, retaining current Superadmin/project permissions and the unchanged remote-head gate. A stale revision/branch or provider failure rolls back the review. Legacy calls without approval still require a separately recorded team review. The manual provider link only opens a form: the user submits it there under the provider's permissions.

Chat's `push_prepared_fix` offers a revision-bound **Review and push** card for shared prepared runs, including older Superadmin runs. It records no review or push job by itself. After loading the saved diff and inspecting the checks, **Confirm approval and push** submits `POST /runs/:id/push` with `{ "approval": { "approved": true, "revision": "<review revision>" } }`. The existing role, project, full-diff and saved-patch checks apply. Review, audit/notifications and job queueing commit together or all roll back; a stale revision is rejected. Calls without this optional body retain the existing requirement for a previously recorded review. External MCP clients retain that workflow. PR creation is refused until the branch is ready for test.

The inbox, unread counts and read operations are scoped to the selected team and active membership. Prepared work notifies eligible reviewers; published branches notify team Superadmins. Review decisions notify the requester. Recipient email jobs are deduplicated and membership-checked again before sending; inbox persistence is independent of mail success. Provider delivery is at-least-once, so a crash after sending can still cause a duplicate email. Configure a real mail provider and run the worker for actual delivery. SSE activity also revalidates the session/team while streaming.

### Approval-gated ticket automation

Super admins configure `GET/PUT /projects/:project_id/ticket-automation` after connecting the project's tracker.
Supported incoming events are Azure Boards `workitem.updated` at `POST /webhooks/azure-boards`, and Jira `jira:issue_created` / `jira:issue_updated` at `POST /webhooks/jira`.
Azure uses the configured `webhooks.azure_devops_secret` through Basic authentication. Jira uses `webhooks.jira_secret` in `X-SDLC-Webhook-Secret` and a webhook delivery identifier.
Keep these endpoints behind HTTPS outside local development.

Matching labels create proposals, not jobs. `GET /ticket-automation/proposals` supplies the approval inbox; `POST /ticket-automation/proposals/:id/approve` or `/reject` requires an explicit decision. Delivery replay and unchanged ticket-content duplicates do not create duplicate proposals. Approval re-fetches the ticket and uses normal start permissions, budget, daily limits and project concurrency controls; changed content requires re-review. The approval claim, run, queue records and notifications commit together, preventing duplicate starts. Reconciling an abandoned claim does not start work: recovered proposals require another explicit approval, and recovery or rejection prevents an old approval handler from queueing work later. No ticket comments, status changes or code publication are authorized by an inbound webhook alone.

### GitHub App repository access

Configure `github_app.id`, `github_app.slug` and a PEM `github_app.private_key` on the server, register/install the App on selected repositories, then associate its installation ID in Integrations. Management requires a Super admin whose connected GitHub identity owns the personal account or has active organization-admin membership; organization checks may need reconnecting OAuth with `read:org`. One installation cannot be associated with two teams simultaneously.

App-backed onboarding issues fresh installation tokens scoped to one repository and validates the provider response. Contents and Pull requests permissions are needed for repository work; delivery workflows additionally require Actions access. The pipeline refreshes host Git authentication before publication rather than reusing a potentially expired clone token. Existing OAuth-backed projects stay OAuth-backed. Disconnecting local App association blocks future use by App-backed projects, but does not revoke tokens already issued by GitHub; remove/revoke the installation in GitHub when immediate revocation is required. No App credentials are exposed to the UI or sandbox.

### Live Workspace APIs and private preview gateway

| Method and path | Behavior |
|---|---|
| `GET /runs/:id/preview` | Member; infrastructure availability and latest preview status, no execution |
| `POST /runs/:id/preview` | Project push roles; `{approved:true,commit_sha,command,port,ttl_minutes}`; exact published commit, port 1024-65535, lifetime 5-30 minutes |
| `POST /runs/:id/preview/:preview_id/stop` | Project push roles; `{approved:true}` destroys the owned container and revokes grants |
| `POST /runs/:id/preview/:preview_id/link` | Member; `{}` returns a one-use, session-bound link, valid at most five minutes |
| `POST /runs/:id/preview/:preview_id/verify` | Project push roles; `{approved:true,path:"/"}` runs actual desktop/mobile browser checks and stores private artifacts |
| `GET /runs/:id/evidence` | Member; bounded chronological replay, check/diff provenance, artifact metadata and explicit expiry/truncation |
| `GET /runs/:id/evidence/artifacts/:artifact_id` | Member; authenticated download, bound to the run/SHA and retention |
| `GET /runs/:id/intelligence?query=profile` | Member; bounded lexical results and advisory component/test suggestions at a recorded commit; optional `commit_sha` |

Previews are disabled unless `WORKSPACE_PREVIEW_ORIGIN` is configured, for example `https://{id}.preview.example.net`. Use wildcard DNS/TLS for that dedicated domain, preserve Host through the reverse proxy and route to `WORKSPACE_PREVIEW_PORT` (default 8101, separate from the API port). Do not expose the API's authenticated origin as the preview origin. Development alone permits `http://{id}.localhost:8101`. The gateway starts with the API, uses no request URL/cookie logging, and forwards neither user credentials nor upstream Set-Cookie headers. A ticket is consumed once and redeemed into a host-only HttpOnly cookie; every subsequent request checks the live session, active membership, matching run SHA and expiration.

The server clones/checks out the exact published source with SCM credentials outside the sandbox. Only filtered tracked regular files enter the disposable container. Runtime images must include Node.js for the bounded loopback HTTP bridge; no repository code runs on the API host. Dependency installation follows `SANDBOX_NETWORK`; `open` is broad outbound access, not an egress allowlist. Use dedicated Docker workers and network controls, or `none` with prebuilt dependencies, for stronger install-time isolation. Runtime network attachments are removed before readiness. Containers publish no host ports, run non-root with read-only rootfs and resource limits, and auto-remove at their bounded lifetime. A 30-second sweep expires database grants; stopping and late-start fences prevent abandoned requests from resurrecting a stopped preview. Two active previews per team are allowed.

The first gateway supports GET/HEAD, uncompressed responses up to 1 MiB, same-preview redirects and isolated per-preview subdomains. It blocks other methods/external redirects and does not provide WebSockets, application login cookies, multi-service startup or active-working-tree previews. Configure an explicit start command suitable for the project's runtime; it is not guessed or executed automatically.

Browser verification uses a separate `mcr.microsoft.com/playwright:v<VERSION>-noble` worker matching the pinned production `playwright-core` package. Trusted host tooling and axe are copied to that worker, not installed from repository-controlled code. It shares the preview's disconnected loopback network, blocks external browser requests, records 1280x800 and 390x844 viewports, HTTP status, console/page errors, horizontal overflow, accessibility violations and screenshots. The audit context bypasses page CSP to inject axe; CSP enforcement is not being tested. This is a bounded smoke check, not arbitrary business-flow automation or semantic requirement proof. Image pulls and a working Docker daemon are prerequisites. Browser verification has separate consent because screenshots can contain sensitive content; textual redaction cannot guarantee screenshot sanitization.

Artifacts are limited to 2 MiB each, 10 MiB/100 per run. Replay is capped at 5,000 events with explicit truncation. Evidence and repository indexes expire under `RETENTION_RUN_EVENTS_DAYS` and are removed by maintenance. Repository intelligence is a bounded lexical index, not embeddings/call-graph analysis; its planning context is untrusted reference and suggestions never replace independent full project checks.

`npm run test:browser --workspace sdlc-admin` exercises the actual browser runner against trusted local fixtures; install Chromium through the existing UI Playwright tooling first. This separate test does not execute customer repository code on the host and does not claim Docker validation. Database tests must still use an explicitly isolated database.

### Production feedback APIs

| Method and path | Access and behavior |
|---|---|
| `GET /runs/:id/readiness` | Member; historical snapshot, always marked as requiring refresh |
| `POST /runs/:id/readiness/refresh` | Member; reads GitHub checks/statuses/reviews/protection/rules at the exact PR head; no external writes |
| `GET/PUT /projects/:id/quality/policy` | Members read; Super admins configure disabled-by-default quality gates |
| `GET/POST /projects/:id/quality/reports` | Members read; project push roles import bounded SHA-scoped evidence |
| `GET /projects/:id/quality/gate` | Members evaluate current evidence and active exceptions for a full commit SHA |
| `GET/POST /projects/:id/quality/exceptions` | Members read; Super admins create reasoned, expiring SHA/target-scoped exceptions; `POST .../:exception_id/revoke` revokes |
| `GET/PUT /projects/:id/monitoring` | Members read; Super admins enable/disable ingestion |
| `POST /projects/:id/monitoring/secret` | Super admin; returns a newly generated secret once and invalidates the previous one |
| `POST /webhooks/monitoring/:id` | Requires `Authorization: Bearer <monitoring-secret>`; ingests an alert, never starts a run |
| `GET /projects/:id/monitoring/proposals` | Members read; `/approve` and `/reject` require explicit confirmation and current project start permission |
| `GET/POST /projects/:id/release-bundles` | Members read; project push roles draft from up to 20 merged runs |
| `POST /projects/:id/release-bundles/:bundle_id/publish` | Super admin; exact `content_hash`, `approved: true` and `checks_confirmed: true`; immutable internal publication only |
| `GET /projects/:id/delivery-analytics?days=30&environment=production` | Super admin; bounded 1-365 day project/team-scoped metrics with provenance and missing-data counts |

Readiness supports GitHub only. The App/OAuth account needs Checks/status/review access and permission to read branch protection and active repository rules. A 403/404 for policy evidence is unknown, not an unprotected-branch pass. Bounded responses, stale approvals, missing required checks, incompatible repository/branches and moving PR heads cannot produce a ready result. Code-owner/last-pusher requirements and unsupported rules need provider-side confirmation. These snapshots are evidence, not merge authorization.

Quality report imports use `{commit_sha, kind, source, payload}`. Kinds are `sarif`, `coverage` (for example `{"percentage":85}`), and `dependencies` (normalized components/licenses/vulnerabilities or supported CycloneDX). Every report is immutable and explicitly **operator-imported**. Policies configure `enabled`, `required_kinds`, `blocked_severities`, `blocked_licenses` and `minimum_coverage`. Missing required evidence fails a configured gate. Latest reports are selected deterministically; exceptions need a reason, target and expiry, and revocation/expiry changes evaluation. License names are syntactically checked, not registry-certified. Project-row locks serialize policy/report/exception changes with internal bundle publication. No scanner is automatically executed and repository code is not uploaded.

For monitoring, generate a secret on the project Monitoring page, enable ingestion, then configure an HTTPS adapter that sends `delivery_id`, `source`, `service`, `environment`, `observedAt` (ISO timestamp with timezone), `severity`, `summary` and optionally `release_id`. This is a generic normalized adapter contract, not native Azure Monitor/Sentry signature support. Do not send secrets or full production logs. Alert content is treated as untrusted context. Ingestion deduplicates deliveries/proposals and scopes release links to the project. Approve with `{approved:true}` or reject with `{rejected:true}`. An abandoned approval claim is reconciled with 409 and requires another explicit approval; stale handlers are fenced at the run-creation transaction.

Bundles include recorded requirement claims and test references, not semantic proof. Operators supply deployment checks and rollback instructions; confirming them is not execution evidence. Publishing re-reads provider readiness, verifies the merged SHA and unchanged source, then locks the project and re-evaluates quality/current admin membership transactionally. It creates neither a GitHub Release nor a deployment. Existing push, PR and workflow-dispatch permissions remain unchanged.

Analytics deliberately distinguish run cohorts from environment-specific workflow outcomes. Merge time is the observed merge receipt (not the run's earlier `finished_at`); workflow completion time is retained on first completed observation. Old deliveries with no trustworthy completion timestamp are reported separately. Reported recovery pairs degradation and health for a release-linked service/environment; absent/unresolved observations yield no recovery sample. Costs use current configured `USAGE_PRICES`, not invoices; any unpriced run makes complete cohort spend unavailable. See the response's `methodology` field for denominators and sampling limitations.

### Approved GitHub Actions delivery

`GET/PUT /projects/:id/delivery-config` reads/configures a trusted workflow and allowed environments (Super admin writes).
`GET/POST /projects/:id/delivery-actions` lists or creates pending deploy/rollback/health-check requests (project push roles create).
`POST /projects/:id/delivery-actions/:action_id/approve` requires a Super admin and `{ "approved": true }` before external dispatch.
`POST .../:action_id/refresh` reads the correlated workflow status without redispatching; `POST .../:action_id/cancel` cancels pending requests only.
Each request requires `operation`, `environment`, `version` and a full `commit_sha` on base-branch history.
Dispatches may cost money and change live resources. Uncertain outcomes block further delivery to that environment pending reconciliation.
See the [workflow contract and protected-environment setup](../infra/README.md#delivery-and-operations).

### Release and health evidence

| Method & path                                                        | Who                             | Purpose                                                  |
| -------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------- |
| `GET /projects/:id/releases` · `GET /projects/:id/health-evidence`   | Member                          | Query up to 100 release outcomes and health observations |
| `POST /projects/:id/releases` · `POST /projects/:id/health-evidence` | Super admin, Solution developer | Record operator-reported deployment and health evidence  |

Evidence writes are scoped to a project in the current team and follow the project's push-role policy. They record reported release version/environment/status, commit and deployment URL, plus service health observations optionally linked to a release. This is tracking only: these endpoints do not deploy, roll back, run probes, or query a cloud/monitoring provider. Writes are audit logged.

### Notifications, usage, MCP servers and operations

| Method & path                                                                                           | Who                        | Purpose                                                               |
| ------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------- |
| `GET` · `POST /notification-channels`, `PATCH …/:id`, `POST …/:id/test`, `DELETE …/:id`                  | Super admin (list: member) | Slack, Teams, Telegram and email destinations; event/scope preferences |
| `GET /notification-connections/status`, `POST …/:provider/start`                                      | Super admin               | Slack OAuth / Telegram pairing availability and one-time links       |
| `GET …/telegram/:id`, `POST …/telegram/:id/confirm`, `DELETE …/telegram/:id`                           | Initiating Super admin    | Check, explicitly confirm, or cancel private-chat pairing             |
| `GET /notifications/inbox`, `PATCH /notifications/inbox/:id/read`, `POST /notifications/inbox/read-all` | Member                     | List and mark the current user's in-app run notifications             |
| `GET` · `PUT /notifications/preferences`                                                                | Member                     | Read and update per-event in-app notification preferences             |
| `GET /usage/summary` · `PUT /usage/budget`                                                              | Member / Super admin       | Token usage and cost estimate; monthly token budget                   |
| `GET` · `POST /mcp-servers`, `PATCH` · `DELETE …/:id`, `POST …/:id/test`                                | Super admin (list: member) | External MCP servers added to the chat agent                          |
| `POST /mcp`                                                                                             | User                       | MCP endpoint (Streamable HTTP, stateless) exposing the platform tools |
| `POST /webhooks/github` · `/webhooks/azure-devops`                                                      | Signed by secret           | PR merged / closed events                                             |
| `GET /health`                                                                                           | Public                     | Liveness and database check                                           |
| `GET /metrics`, `GET /ops/jobs`, `POST /ops/jobs/:id/retry`                                             | `metrics.token`            | Prometheus metrics, dead-letter jobs                                  |

## Tools overview (MCP)

### `sdlc-platform` — chat agent and external MCP clients

| Group         | Tool                                                            | Who                             | What it does                                                                                               |
| ------------- | --------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Accounts      | `list_connections`, `connect_account`                           | User                            | Show connected accounts; return an OAuth link to connect one                                               |
| Projects      | `list_repositories`, `onboard_project`, `connect_ticket_system` | Super admin                     | Browse repositories, onboard a project, link Jira / Azure Boards                                           |
| Projects      | `list_projects`, `get_project`                                  | Member                          | List and describe the team's projects                                                                      |
| Tickets       | `get_ticket`                                                    | Member                          | Fetch a ticket with acceptance criteria and attachments                                                    |
| Fix runs      | `propose_plan`                                                  | Member                          | Show a plan card and wait for approval                                                                     |
| Fix runs      | `start_fix`, `retry_fix`, `get_run_status`, `list_my_runs`, `cancel_fix` | Member                    | Start, explicitly retry, follow and cancel fixes                                                            |
| Fix runs      | `push_prepared_fix`                                             | Super admin, Solution developer | "push run &lt;id&gt;": push a contributor's prepared fix                                                   |
| Fix runs      | `raise_pull_request`, `close_pull_request`                      | Super admin                     | Offer manual run-page review or explicit chat confirmation before PR creation (the tool itself never creates it); close a PR SDLC Agent raised |
| Notifications | `list_notification_channels`                                    | Member                          | List channels                                                                                              |
| Notifications | `add_notification_channel`, `test_notification_channel`         | Super admin                     | Add and test channels                                                                                      |

External clients, e.g. VS Code `.vscode/mcp.json`, are set up step by step in [MCP setup](#mcp-setup) below.

### Fix agent — four servers created per run

| Server        | Tools                                                                                           | What they do                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ticket`      | `get_ticket`, `view_ticket_attachment`                                                          | The run's ticket snapshot and its screenshots / logs                                                                                               |
| `workspace`   | `list_files`, `read_file`, `search_code`, `write_file`, `edit_file`, `replace_lines`, `delete_file`, `show_diff` | Read and edit the cloned repository; path-guarded, protected paths refused, CRLF-tolerant edits and revision-checked line replacements |
| `sandbox`     | `get_toolchain`, `run_checks`, `run_command`                                                    | Run install / build / lint / test and other commands in the container (edit-only runs report "not run")                                            |
| `fix-control` | `submit_fix`, `request_clarification`                                                           | Finish with root cause, summary, acceptance-criteria mapping, regression tests, test steps and a 4–5 word commit title; or ask the user a question |

`read_file` defaults to 200 lines (explicit ranges allow up to 800) and returns display-only line numbers plus a whole-file revision. After an exact-text edit mismatch, the agent should read the affected range and use `replace_lines` with that revision, inclusive line range and replacement text. Stale revisions are rejected; untouched text, line-ending style and line boundaries are preserved. Three failed edits of the same file without a successful mutation stop the run with an explicit edit-loop error, including across fix attempts and SDK-managed tool calls. Reads and writes to other files do not reset that counter. Token and verification limits remain unchanged.

## MCP setup

SDLC Agent uses MCP in three ways. Only the first two need any setup.

| Direction                              | What                                                                                                   | Setup                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| **In: external clients → SDLC Agent**  | VS Code, Claude Desktop, MCP Inspector or your own agent call the `sdlc-platform` tools at `POST /mcp` | Point the client at the endpoint with a bearer token (below)                |
| **Out: SDLC Agent → external servers** | The chat agent also uses tools from MCP servers your team adds (e.g. a docs or monitoring server)      | Super admin adds them on the **Workspace** page or with `POST /mcp-servers` |
| **Internal**                           | Chat agent ↔ `sdlc-platform`; fix agent ↔ `ticket` / `workspace` / `sandbox` / `fix-control`           | None: connected in-process over an in-memory transport                      |

### 1. The endpoint

- **URL:** `http://localhost:8000/mcp` locally (`<app.public_url>/mcp` when deployed).
- **Transport:** MCP **Streamable HTTP**, stateless, JSON responses. Only `POST` is accepted (`GET` / `DELETE` return 405), so no session id is needed.
- **Auth:** `Authorization: Bearer <access token>` — the same token the web app uses. Every tool runs as that user, in their **current team**, with their **role** (e.g. a Contributor's `push_prepared_fix` call is refused).

### 2. Get an access token

Access tokens are short-lived (`session.access_ttl_minutes`, default 15 minutes); get a fresh one when the client reports 401.

| Where                     | How                                                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Development (any account) | `POST /auth/dev-login` (only when `environment: development`):                                                                                                                 |
|                           | `$r = Invoke-RestMethod -Method Post http://localhost:8000/auth/dev-login -ContentType 'application/json' -Body '{"email":"you@gmail.com"}'; $r.access_token \| Set-Clipboard` |
| Email + password account  | `POST /auth/login` with `{ "email", "password" }`; the response's `access_token`                                                                                               |
| Signed in to the web app  | Browser DevTools → _Application_ → _Local Storage_ → `http://localhost:3000` → key `sdlc.access_token`                                                                         |

Use an account that is a member of the team whose projects the client should see; switch team first in the web app (or `POST /teams/switch`) if needed.

### 3a. VS Code (GitHub Copilot agent mode)

Create `.vscode/mcp.json` in any workspace:

```json
{
  "servers": {
    "sdlc-agent": {
      "type": "http",
      "url": "http://localhost:8000/mcp",
      "headers": { "Authorization": "Bearer ${input:sdlcToken}" }
    }
  },
  "inputs": [{ "id": "sdlcToken", "type": "promptString", "description": "SDLC Agent access token", "password": true }]
}
```

Click **Start** above the server entry, paste the token when asked, then in Copilot Chat (Agent mode) open the tools list: the 20 `sdlc-platform` tools appear. Try _"list my projects"_ or _"get ticket SCRUM-2"_.

### 3b. MCP Inspector (testing the tools by hand)

```powershell
npx @modelcontextprotocol/inspector
```

In the Inspector UI: **Transport** = _Streamable HTTP_, **URL** = `http://localhost:8000/mcp`, add header `Authorization: Bearer <token>` (Authentication section), **Connect** → **Tools** → **List Tools**, pick a tool, fill its arguments, **Run Tool**.

### 3c. Claude Desktop and other stdio-only clients

Clients that only speak stdio can bridge to the HTTP endpoint with `mcp-remote`, e.g. in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "sdlc-agent": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:8000/mcp", "--header", "Authorization:Bearer <token>"]
    }
  }
}
```

### 3d. Raw JSON-RPC (scripts, health checks)

```powershell
$h = @{ Authorization = "Bearer $token"; Accept = "application/json, text/event-stream" }
$init = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"ps","version":"1"}}}'
Invoke-RestMethod -Method Post http://localhost:8000/mcp -Headers $h -ContentType 'application/json' -Body $init
$list = '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
(Invoke-RestMethod -Method Post http://localhost:8000/mcp -Headers $h -ContentType 'application/json' -Body $list).result.tools.name
$call = '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_projects","arguments":{}}}'
(Invoke-RestMethod -Method Post http://localhost:8000/mcp -Headers $h -ContentType 'application/json' -Body $call).result.content.text
```

### 4. Add external MCP servers to the chat agent (Super admin)

1. Open **Workspace** in the web app (or call the API) and add the server: name, Streamable HTTP URL, optional headers (e.g. `Authorization`; stored encrypted).
   ```powershell
   $body = '{"name":"docs","url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer abc"}}'
   Invoke-RestMethod -Method Post http://localhost:8000/mcp-servers -Headers @{ Authorization = "Bearer $token" } -ContentType 'application/json' -Body $body
   ```
2. **Test** (`POST /mcp-servers/:id/test`) connects and lists its tools; the discovered tool names are saved.
3. In chat, the composer's **Tools** popover lists the server; switch it on for a conversation. Its tools are offered to the model next to the platform tools.

Rules: the URL must be **https** (plain `http` only for `localhost` in development) and, outside development, must not resolve to a private, loopback, link-local or cloud-metadata address. A server that keeps failing is skipped for a cool-down period instead of slowing every chat turn. Disable or edit it with `PATCH /mcp-servers/:id`, remove it with `DELETE`.

### Troubleshooting

| Symptom                                                                           | Cause / fix                                                                      |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `401 Unauthorized`                                                                | Token missing, expired (15 min) or the session was signed out: get a new token   |
| A tool returns _"Only Super admin can do this; you are Contributor in this team"_ | Role check: use an account with that role, or switch to a team where you have it |
| `405 Method Not Allowed`                                                          | The client tried GET/SSE sessions; use Streamable HTTP with POST (stateless)     |
| Tools list is empty in VS Code                                                    | The server isn't started (click **Start**) or the token prompt was dismissed     |
| External server shows an error on **Test**                                        | Wrong URL or headers, not https, or a private address outside development        |

## A fix run, step by step

| Status                            | What happens                                                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `queued`                          | `start_fix` / `POST /runs` creates the run (one active run per project) and enqueues a `fix_run` job                                                                                    |
| `cloning`                         | The repository is cloned into a temporary folder with the onboarding user's OAuth token (passed through the environment, never the URL)                                                 |
| `preparing`                       | Toolchain detected; branch `bugfix/<ticket>` or `feature/<ticket>` created; Docker checked (else edit-only); dependencies installed in the sandbox                                      |
| `fixing`                          | The fix agent works through the MCP tools until it calls `submit_fix` or `request_clarification` (→ `needs_input`)                                                                      |
| `verifying`                       | Independent checks: change limits, protected paths, secret scan, fresh-sandbox install / build / lint / test, regression test. Failures go back to the agent (up to `run.max_attempts`) |
| `prepared`                        | Current team/project permissions allow preparation only: the checked fix is saved (patch + summary) and nothing is pushed; an authorized user can push it with `POST /runs/:id/push`                 |
| `pushing`                         | The patch is saved first (so a failed push can be retried without the AI), then committed as `<TICKET>: <short title>` and pushed                                                       |
| `ready_for_test`                  | Chat message with test steps, emails / channels notified (ticket comments are not posted automatically)                                                                                 |
| `pr_raised` → `merged` / `closed` | After a Super admin raises the PR; merge and close come back through webhooks, or `close-pull-request`                                                                                  |
| `failed` / `cancelled`            | With a clear reason in the run log and chat; a later run for the same ticket reuses a saved, checked fix                                                                                |

Notifications (`fix_started`, `input_needed`, `fix_prepared`, `fix_ready`, `fix_failed`, `pr_raised`, `pr_merged`, `pr_closed`) are written to the requester's in-app inbox unless that event is disabled, and go to subscribed channels and, by email, to the person who started the run.

#### Connecting notification destinations

The Integrations page provides Slack, Teams and Telegram connection cards, plus Outlook, Gmail and Resend email recipients.
Resend destinations use the shared Resend SMTP configuration described above.
Super admins can select projects and events, pause destinations, send a test, manage preferences and disconnect.
Stored credentials are encrypted and never returned to the browser. Cards distinguish saved connections from tests:
new destinations say **Not tested yet**; failed tests or exhausted delivery retries show **Needs attention**.
Disconnecting deletes the local destination, not the provider app/workflow/bot.

- **Slack:** create a Slack app with the `incoming-webhook` bot scope and enable Incoming Webhooks.
  Register `<app.public_url>/notification-connections/slack/callback` as its OAuth redirect URL.
  Configure `slack.client_id` and `slack.client_secret` in the ignored YAML configuration (or
  `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` in a secret store), then restart the API.
  **Connect Slack** authorizes the workspace/channel selection with only `incoming-webhook`.
  The returned webhook is encrypted; unused OAuth access tokens are not stored.
  Pasting an existing Slack incoming-webhook URL remains available without OAuth app configuration.
- **Teams:** use Workflows with **When a Teams webhook request is received**, choose **Anyone** as the trigger's
  authentication mode, select the channel and save, then paste its HTTP POST URL. The URL is a credential: keep it private.
  Add a workflow co-owner to avoid orphaning it. Use [Workflows setup](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook),
  not the retired Office 365 connectors. No Microsoft OAuth app is needed for this notification-only flow.
- **Telegram:** create a dedicated bot through BotFather. Configure `telegram.bot_token` and
  `telegram.webhook_secret` (16-256 random ASCII letters/digits/underscores/hyphens), or the matching uppercase
  environment variables. Restart the API. No bot token is requested from end users.
  Starting a connection calls `getMe` and `setWebhook`, registering
  `<app.public_url>/notification-connections/telegram/webhook` with the secret header and message-only updates.
  **Do not reuse a bot whose webhook belongs to another application:** registering replaces that bot's webhook.
  Open the generated bot link, press Start, return to the dialog and explicitly confirm the displayed private chat.
  Groups/channels and chat-based agent commands are not supported. Closing the dialog cancels its pending link;
  abandoned links expire after ten minutes.

Slack OAuth and Telegram require `app.public_url` / `APP_PUBLIC_URL` to be a reachable public HTTPS API origin;
use an HTTPS tunnel for local development. `app.frontend_url` determines the fixed Slack return destination.
State/pairing tokens are hashed, single-use, session/team-bound and expire after ten minutes.
Completion rechecks the initiating user's current admin membership, session and active team.
Telegram webhook requests must supply the configured `X-Telegram-Bot-Api-Secret-Token`.
The shared bot's outbound token must also be available to workers. Provider URL credentials are redacted from logs.
Until these operator settings exist, the UI explains unavailable connection methods rather than claiming they work.
Validate real delivery with **Send test** after provisioning; automated tests use fake providers only.

`POST /runs/:id/retry` accepts `{ "approved": true, "instructions": "..." }` for failed, cancelled or awaiting-input runs. It creates a new run with the original model and request requirements; ticket work is fetched again. Omit instructions to retain prior guidance, or pass an empty string to clear it. Awaiting-input runs require a nonempty answer. Retries enforce current project permissions, budget, daily limits and one-active-run rules, and are audited with the source run ID. They never inherit an existing-PR write approval or another user's private chat. The `retry_fix` MCP tool appends its extra instructions to the original guidance and retains the current chat.

Before any branch publication, the worker rechecks active user/team membership, current push role (Developer or Superadmin) and current project push policy. A revoked prepared-push approver fails before cloning. A role allowed to start work but not push receives a prepared fix instead of bypassing project policy. These checks cannot recall a remote push once it has begun.

Run SSE streams drain all committed event pages before emitting `complete`; clients can resume with `after_id` even for a finished run.

Run details include an advisory `requirements_evidence` checklist against the original criteria. The model may supply `implementation_paths`, `test_paths` and explicit `not_met` claims in `submit_fix`; references must match changed files, and test references must also be declared regression-test paths. Claims are retained with a successfully checked submission. Passing the independent test command corroborates a reference, not the semantic correctness of an individual criterion.

`GET /runs/:id/diff` returns `{ available, diff }`. The stored display snapshot is capped at 512 KiB input, 100 files and 5,000 content lines, with explicit truncation, binary-content omission and recognizable-credential redaction. Snapshots can include failed verification attempts and do not track later remote changes. Published runs discard executable patches but retain bounded review snapshots until run-event retention expires. Legacy prepared patches can still supply a display snapshot.

Recovery actions require `{ "approved": true, "expected_status": "..." }`. A queued job or live lease blocks reconciliation; only stale active work can be marked failed. It does not enqueue a replacement, delete a branch or undo an in-flight remote push. Inspect the repository, then use the existing confirmed new-run retry flow. The operator dead-job retry endpoint refuses `fix_run` jobs.

## Data model

| Area                         | Tables                                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity and teams           | `orgs` (teams), `users`, `team_memberships`, `org_invites`, `auth_sessions`, `oauth_states`, `email_tokens`, `rate_limits`                          |
| Integrations                 | `oauth_connections`, `projects`, `repositories`, `ticket_integrations`, `tickets`, `workspace_mcp_servers`                                          |
| Work                         | `chat_sessions`, `chat_messages`, `chat_attachments`, `agent_runs`, `run_events`, `jobs`, `job_events`                                              |
| Notifications and compliance | `notification_channels`, `notifications`, `user_notifications`, `user_notification_preferences`, `webhook_events`, `audit_log`, `storage_deletions` |

To change the schema add a new `migrations/NNNN_name.sql`; never edit one that has been applied.

## Under the hood (quick notes)

- **Sessions:** 15-minute HS256 access JWT carrying the session id, checked against the database on every request; rotating httpOnly refresh cookie with reuse detection.
- **Secrets:** AES-256-GCM with a key ring; `npm run rotate-keys` re-encrypts after rotation; the key can come from Azure Key Vault.
- **Guardrails:** per-run token, time and tool-call caps; daily runs per user; a monthly token budget per team (HTTP 402 when used up).
- **Security headers:** `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, strict CSP, HSTS outside development, request body limits, strict CORS in production.
- **Observability:** shared redacted Pino logging, request/error references end to end, bounded authenticated browser reports, Prometheus metrics and optional OpenTelemetry OTLP/HTTP traces across requests, jobs, providers and models.
- **Resilience:** job heartbeats and leases, retained attempt history, stale-job recovery, guarded team recovery UI, and confirmed contextual retries. `/ops/jobs` retry never replays a fix job.
- **Retention:** expired tokens, sessions, OAuth states, unsent attachments, old run events/review snapshots and finished jobs are purged by the maintenance pass. Job history cascades when its job is removed.

## Production logging and tracing

After updating, run `npm install` from the repository root and restart API/worker processes. Migration
`0031_job_trace_context.sql` adds the nullable job trace carrier without deleting records. Migrate before
starting the updated workers (`npm run migrate --workspace sdlc-admin`); the API also migrates on startup.
No database reset is required.

JSON severity is a lowercase name, not a number: `"level":"trace"`, `"debug"`, `"info"`, `"warn"`,
`"error"` or `"fatal"`. These retain Pino's normal filtering order (10, 20, 30, 40, 50, 60 internally);
numeric levels are not emitted.

| Setting | Default | Purpose |
| --- | --- | --- |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`; use debug temporarily while investigating |
| `APP_RELEASE` | `GIT_SHA`, then package version | Explicit deployed release identifier; set on API and workers |
| `GIT_SHA` | unset | Deployment-injected commit SHA when `APP_RELEASE` is not set |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | unset | Full OTLP/HTTP **JSON** traces endpoint, e.g. `https://collector.example.net/v1/traces`; unset disables generic export |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | Secret-store-injected comma-separated `name=value` headers; percent-encode values when needed |
| `OTEL_TRACE_SAMPLE_RATE` | `1` | Parent-based trace sampling ratio from 0 to 1; incoming parent decisions are respected |

Use HTTPS outside development (loopback collectors may use HTTP). Collector URLs must not contain credentials,
query strings or fragments; use the headers setting for authentication. Standard `OTEL_TRACES_SAMPLER` and
`OTEL_TRACES_SAMPLER_ARG` environment overrides take precedence over the sampling-ratio setting. Explicit HTTP,
job, provider and model spans are exported; automatic request/body instrumentation is intentionally not installed.
Telemetry export failure is logged without collector credentials and does not change application results.
Every line has `service`, `component`, `environment`, `release` and `event`; embedded workers use
`service: api`, `component: worker`. Unclassified legacy messages use `event: application.log`.
Operational JSON uses camelCase context (`requestId`, `userId`, `durationMs`); API bodies and database
columns retain their existing snake_case names (`request_id`, `error_id`). HTTP `path` is the matched route
template, never raw query parameters.

### LangSmith Developer dashboard

LangSmith is optional and does not require LangChain or moving agent execution to LangSmith hosting.
The [Developer plan](https://www.langchain.com/pricing) currently includes one seat and 5,000 base traces
per month; additional trace volume and some evaluation usage can be charged. Model-provider usage is separate.
Sampling is not a hard billing limit: review usage and billing controls in your LangSmith account.

1. Sign up for Developer at [LangSmith](https://smith.langchain.com/). [Create an agent](https://docs.langchain.com/langsmith/create-an-agent)
   with an identifier such as `sdlc-agent` for tracing; no hosted Agent Server is needed.
2. Create an API key in LangSmith and put it only in the git-ignored `config/config.yaml` or your secret store.
   Never paste keys into chat, frontend settings, commits or logs.
3. Configure the following section (real environment variables override YAML). Do not combine this mode
   with `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or `OTEL_EXPORTER_OTLP_HEADERS`; ambiguous configurations fail startup.

   ```yaml
   langsmith:
     tracing: true
     api_key: <your-langsmith-api-key>
     agent_id: sdlc-agent
     agent_environment: local
     endpoint: https://apac.api.smith.langchain.com
   ```

   Environment equivalents are `LANGSMITH_TRACING`, `LANGSMITH_API_KEY`, `LANGSMITH_AGENT_ID`,
   `LANGSMITH_AGENT_ENVIRONMENT` and `LANGSMITH_ENDPOINT`. The default is disabled, even with a key present.
   Environment must be `local`, `development`, `staging` or `production`; agent identifiers are 1-63 lowercase
   letters, digits or hyphens, beginning with a letter and ending with a letter or digit.
   Set optional `LANGSMITH_WORKSPACE_ID` / `langsmith.workspace_id` if your key requires a workspace UUID.
   The default endpoint is APAC. For US or EU data residency, use `https://api.smith.langchain.com`
   or `https://eu.api.smith.langchain.com` respectively, with the matching account/key.
   Supply the API origin only, not a dashboard URL or `/otel` path.
4. Restart both API and standalone workers. Start a chat/fix, then open the agent's selected environment
   in LangSmith to inspect its traces. `telemetry.started` logs `destination: langsmith`.
   A successful startup means export is configured, not that LangSmith has accepted a trace.
   `telemetry.export.failed` indicates an ingestion/authentication/network problem; verify the key,
   agent/environment, workspace and region without logging the credentials.
5. After verifying your first trace with `OTEL_TRACE_SAMPLE_RATE=1`, reduce it if needed (for example
   `0.1` for approximately 10% of root traces). API traffic also produces traces; one user request/run
   does not necessarily equal one billable trace. Parent sampling decisions and standard sampler
   environment overrides are still respected. Set `LANGSMITH_TRACING=false` to stop LangSmith export.

Exports use the [LangSmith OTLP endpoint](https://docs.langchain.com/langsmith/trace-with-opentelemetry)
over HTTP/protobuf with agent/environment headers. A strict exporter allowlist keeps only HTTP route/method/status,
job attempt, model/provider, tool name, token counts, timing/status and opaque trace/span IDs; service names are
`sdlc-api` / `sdlc-worker`. Prompts, completions, source code/diffs, file paths, request/user/job IDs,
tool arguments/results, span events/links, resource metadata and raw exception messages/stacks are not exported.
Consequently error traces show failure status, not confidential diagnostic text; use local structured logs for details.
Model cost estimates depend on LangSmith recognizing the reported model/provider; custom deployments/providers may
show token usage without automatic costs. Evaluations are not automatically enabled.

Existing HTTP, queue and provider/model spans retain their parent links. Model token totals and tool
success/failure timings are recorded without content. This dashboard complements, rather than replaces,
the in-app live code panel. Generic OTLP mode keeps its previous payload behavior.

The application always emits JSON, including locally. For a human-readable **viewer only**, run from the root:

```powershell
npm run dev --workspace sdlc-admin | .\node_modules\.bin\pino-pretty.cmd --singleLine
```

**Finding a live failure.** Ask for the reference shown by the UI. Search `requestId` (API failures) or
`errorId` (`client.error.reported` browser failures); the latter may include `relatedRequestId`.
Follow `jobId` / `runId`, and `traceId` / `spanId` when tracing is enabled. Authenticated logs add opaque
`userId` / `teamId`; trusted identity is never taken from the browser report. Failure events include stable
`errorCode`, `retryable` and an operator `action` where known. Expected validation/401 responses are not
server ERRORs. Successful OPTIONS, health and metrics calls are quiet but still counted.

Illustrative JSON excerpts (real lines also include timestamp, service, environment and release):

```json
{"level":"info","event":"http.completed","requestId":"req-123","path":"/runs","statusCode":202,"outcome":"success","durationMs":42}
{"level":"error","event":"run.failed","requestId":"req-123","jobId":17,"runId":"run-456","errorCode":"SCM_AUTH_FAILED","retryable":false,"action":"Reconnect the source-control account and verify repository permissions."}
{"level":"info","event":"run.finished","requestId":"req-123","runId":"run-456","outcome":"failed"}
{"level":"info","event":"job.finished","requestId":"req-123","jobId":17,"outcome":"done","msg":"Worker finished the job; check the run outcome separately"}
```

An accepted HTTP request or completed queue handler does **not** mean the business workflow succeeded.
`run.finished` records actual execution outcomes, including `prepared`, `failed`, `cancelled` and `ready_for_test`.
A `prepared` result is waiting for review/publishing, not a merged pull request. Inspect separate delivery/review
state for publishing and approval.

**Central collection.** Collect JSON stdout from both API and worker containers/processes using the host's log
agent (for example Azure Monitor/Container Apps logs or an OpenTelemetry Collector feeding your chosen store).
Retain JSON fields for searching; group by environment, service and release, and join on request/job/run/trace
IDs. Configure the traces endpoint to the same deployment's collector. This application does not provision a
central store, collector, dashboard or alert subscription. If no host collection is configured, logs remain stdout
and are not durable across restarts.

Give operator logs restricted operational access, not team-member access; team audit history is separate. Apply
your organization's retention policy (for example 14-30 days searchable with restricted archival), encryption
and deletion controls in the collector/store. Alert on sustained HTTP 5xx, `run.failed`, `job.dead_lettered`,
repeated `job.lease_lost` and `telemetry.export.failed`; use metrics for rates/thresholds rather than alerting on
every failed login. Size alert thresholds and sample rates for your traffic.

Migration and key-rotation commands also use the shared structured logger. The uncaught-exception monitor
records a final sanitized fatal event without suppressing Node's normal crash/exit behavior. Native runtime,
third-party subprocess and reverse-proxy stderr are outside Pino's redaction boundary; secure and filter those
streams at collection as well.

Headers, bodies, prompts, diffs and command output are not intentional operational log payloads. URLs lose
query strings/fragments, credentials and known invite/reset token segments are masked, and nested secrets,
error causes and child-logger bindings are sanitized before output. Do not add raw application content to logs:
redaction is defense in depth, not permission to log private data. Browser reports have strict field/size limits,
deduplication and client/server rate limits; browser-originated severity/content is untrusted. They are WARN
events, not proof of a server failure. Source maps and external crash-reporting vendors are not uploaded.

## Testing

```powershell
npm run typecheck --workspace sdlc-admin
npm test --workspace sdlc-admin                      # node:test; explicitly set DATABASE_URL to an isolated test database first
npx --workspace sdlc-admin tsx --test tests/team/team.test.ts   # one file
```

Test seeding refuses an implicit database target or a `DATABASE_URL` changed after configuration was imported. Set the isolated database URL in the child process environment before Node starts; importing settings and only then changing `process.env` is unsafe. Never run fixture resets against the application database.

The fake model provider (`AGENT_PROVIDER=fake` or a `fake:<name>` model) streams `Echo: …` and can call tools, so chat and fix runs can be tested without an AI key; it refuses to run in production.

## Deployment

- `sdlc-admin/Dockerfile` builds the API (port 8000, non-root, migrations on startup). Mount `config/config.yaml` read-only at `/app/config/config.yaml` and/or pass settings as environment variables.
- Production checklist: `environment: production`, https `app.public_url`, explicit https `cors.origins`, `metrics.token`, a sandbox host that does not share the API's credentials (see [infra/README.md](../infra/README.md)).
