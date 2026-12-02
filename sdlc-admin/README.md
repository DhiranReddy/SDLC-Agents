# SDLC Agent — Backend (`sdlc-admin`)

_API, job worker, AI agents and MCP servers behind the SDLC Agent web app_

Team overview · December 2026

## What is `sdlc-admin`?

`sdlc-admin` is the backend of SDLC Agent. It signs people in, keeps teams, roles, projects and chats in PostgreSQL, talks to GitHub, Azure DevOps, optional Jira/Azure Boards integrations and AI models, and runs isolated **work runs** that turn direct requests or tickets into verified feature branches. The web app (`sdlc-ui`) is one client; any MCP client (VS Code, Claude Desktop…) can use the same tools at `POST /mcp`.

In one line: **REST + SSE API → chat agent with platform tools → background fix run (clone → AI fix in a sandbox → independent verification → push) → notifications → pull request on request.**

## How it's built

- **Runtime:** Node.js 22+, TypeScript (ESM), **Fastify 5** with Zod schemas that validate, serialise and document every route (Swagger UI at `/docs` outside production).
- **Data:** one **PostgreSQL** database. Numbered SQL migrations in `migrations/` are applied automatically at startup (advisory-locked, recorded in `schema_migrations`).
- **AI:** a provider layer over **Anthropic** (default), **Azure OpenAI**, any **OpenAI-compatible** API (NVIDIA, Groq, OpenRouter, Ollama) and per-user **GitHub Copilot**. The conversation is kept in Anthropic's format and translated at the edge, so chat history and work runs work the same with every provider.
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
| `src/agent/`                                          | Agent loop, model providers, MCP toolbox, `servers/platform.ts` (19 tools) and `servers/fix.ts` (14 tools)            |
| `src/runs/`                                           | Fix run service, pipeline, workspace (host clone + sandbox), events, guardrails                                       |
| `src/sandbox/`                                        | `SandboxDriver` interface, Docker driver, Fly Machines stub                                                           |
| `src/notifications/`, `src/mail/`                     | Slack / Teams / Outlook / Gmail senders and transactional mail                                                        |
| `src/jobs/`, `src/maintenance/`, `src/observability/` | Queue, recovery, retention sweeps, request ids, Prometheus metrics, tracing hook                                      |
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
| `azure_devops_oauth`            | `client_id`, `client_secret`, `tenant_id` (default `organizations`) | Azure Repos and Azure Boards                                         |
| `atlassian_oauth`               | `client_id`, `client_secret`                                        | Jira Cloud tickets and comments                                      |
| `gmail`                         | `client_id`, `client_secret`, `refresh_token`, `sender`             | Email via the Gmail API (scope `gmail.send`)                         |
| `outlook`                       | `tenant_id`, `client_id`, `client_secret`, `sender`                 | Email via Microsoft Graph `Mail.Send`                                |
| `mail.provider`                 | `outlook` / `gmail` / `log`                                         | Unset picks the first configured sender, else emails are only logged |
| `notifications.email_requester` | default `true`                                                      | Email the person who started a fix at every stage                    |
| `webhooks`                      | `github_secret`, `azure_devops_secret`                              | PR merged / closed events                                            |

### AI models

| Section                          | Keys                                                                                 | Notes                                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anthropic`                      | `api_key`, `model` (default `claude-opus-5`), `chat_models`, `max_output_tokens`     | Users can connect their own encrypted Anthropic API key from the chat model picker; active models are loaded for that account. Claude.ai subscriptions do not include API access |
| `azure_openai`                   | `endpoint`, `api_key`, `api_version`, `deployments`, `max_output_tokens`             | Each deployment appears as `azure:<deployment>`                                                                                                                                  |
| `openai_compatible`              | `name`, `base_url`, `api_key`, `models`, `temperature`, `top_p`, `max_output_tokens` | e.g. NVIDIA `https://integrate.api.nvidia.com/v1`; models appear as `oc:<model>`; 429/5xx are retried with backoff. The model must support tool calling                          |
| Existing GitHub OAuth connection | —                                                                                    | Users can connect GitHub Copilot from the model picker; the SDK lists models available to that account                                                                           |
| `agent`                          | `chat_model`, `fix_model`                                                            | Defaults for chat and fix runs (any picker id); both default to `anthropic.model`                                                                                                |

Changing a model, key or URL only needs a config edit and an API restart.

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

## Roles and permissions

A user can belong to several teams (`team_memberships`); `users.org_id` is the team they currently work in. Every request resolves the user's role in that team, and routes and MCP tools check it.

| Permission set (`src/models.ts`) | Roles                           | Used for                                                                                          |
| -------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------- |
| `adminRoles`                     | Super admin                     | Team management, onboarding, ticket systems, notification channels, MCP servers, budget, activity |
| `memberRoles`                    | All three                       | Chat, tickets, starting work runs (contributors' changes stop at `prepared`)                      |
| `pushRoles`                      | Super admin, Solution developer | Pushing feature branches, including `POST /runs/:id/push`                                         |
| `pullRequestRoles`               | Super admin                     | Raising and closing pull requests                                                                 |

Rules: the team always keeps one active Super admin; nobody changes their own role or removes themselves; only Super admins create teams; deleting a team first moves every member (with their GitHub/Jira connections) to another of their teams.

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
| `POST /auth/dev-login`                                                                | Development only | Access token without an OAuth provider (for Swagger)                             |

### Teams, members and activity

| Method & path                                             | Who           | Purpose                                                                              |
| --------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------ |
| `GET /teams`                                              | User          | Teams you belong to, with your role in each                                          |
| `POST /teams`                                             | Super admin   | Create a team (you become its Super admin)                                           |
| `POST /teams/switch`                                      | User          | Switch your current team                                                             |
| `PATCH /team` · `DELETE /team`                            | Super admin   | Rename / delete the current team (`confirm_name` required)                           |
| `GET /team/members`                                       | User          | Members of the current team                                                          |
| `PATCH /team/members/:id` · `DELETE /team/members/:id`    | Super admin   | Change role, deactivate / reactivate, remove                                         |
| `POST /team/invites` · `GET` · `DELETE /team/invites/:id` | Super admin   | Invite by email (emailed when a mail sender is configured; link also returned)       |
| `GET /team/invites/lookup` · `POST /team/invites/accept`  | Public / user | Accept page: joining adds the team and makes it current                              |
| `GET /team/audit`                                         | Super admin   | Audit log, filter by action category and actor                                       |
| `GET /team/activity`                                      | Super admin   | Team health (runs, success rate, run time, tokens, failures) and per-member activity |
| `GET /team/activity/sessions` · `/prompts`                | Super admin   | Sign-in sessions with durations; prompts sent to the agent                           |

### Connections, projects and optional tickets

| Method & path                                                    | Who                | Purpose                                                          |
| ---------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------- |
| `GET /connections` · `DELETE /connections/:provider`             | User               | Your GitHub / Azure DevOps / Atlassian connections               |
| `GET /connections/:provider/authorize` · `/callback`             | User               | OAuth connect (tokens stored encrypted, refreshed automatically) |
| `GET /connections/:provider/repositories` · `/branches`          | Super admin        | Repositories and branches for the onboarding picker              |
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

### Fix runs

| Method & path                                          | Who                             | Purpose                                                                                                     |
| ------------------------------------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /runs` · `GET /runs/:id` · `GET /runs/:id/events` | Member                          | Dashboard, detail (who requested / pushed / raised / closed) and timeline                                   |
| `GET /runs/:id/events/stream`                          | Member                          | Authenticated, resumable SSE stream of run activity                                                         |
| `POST /runs`                                           | Member                          | Start a fix (the chat agent uses the same operation)                                                        |
| `POST /runs/:id/cancel`                                | Member (contributors: own runs) | Cancel a run in progress                                                                                    |
| `POST /runs/:id/push`                                  | Super admin, Solution developer | Push a contributor's **prepared** fix without running the AI again                                          |
| `POST /runs/:id/pull-request`                          | Super admin                     | Raise the PR into the base branch (the run page calls this after the user confirms)                         |
| `POST /runs/:id/close-pull-request`                    | Super admin                     | Close / abandon a PR SDLC Agent raised, without merging (branch kept)                                       |
| `GET /runs/:id/review-feedback`                        | Member                          | Read current GitHub review summaries/inline comments or Azure Repos PR threads                              |
| `POST /runs/:id/follow-up`                             | Member                          | Start a new fix using current PR review feedback and the original request (requires `{ "approved": true }`) |
| `POST /runs/:id/ticket-sync`                           | Super admin, Solution developer | Post an approved ticket comment and/or status transition (requires `{ "approved": true }`)                  |

Review feedback is read-only until a member explicitly starts a follow-up. By default this prepares a separate branch. With `update_existing: true`, users with push permission approve appending verified commits to the original same-repository PR branch; a working sandbox, current permission and unchanged PR head are required, and history is never rewritten. No replies are posted to reviewers. Ticket comment/status synchronization performs external writes only when explicitly requested with `approved: true`; Jira status names must match an available transition, while Azure Boards updates `System.State`. These operations are audited.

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
| `GET` · `POST /notification-channels`, `POST /notification-channels/:id/test`, `DELETE …/:id`           | Super admin (list: member) | Slack, Teams, Outlook and Gmail channels per team or project          |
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
| Fix runs      | `start_fix`, `get_run_status`, `list_my_runs`, `cancel_fix`     | Member                          | Start, follow and cancel fixes                                                                             |
| Fix runs      | `push_prepared_fix`                                             | Super admin, Solution developer | "push run &lt;id&gt;": push a contributor's prepared fix                                                   |
| Fix runs      | `raise_pull_request`, `close_pull_request`                      | Super admin                     | Link to the run page to confirm and raise the PR (the tool never creates it); close a PR SDLC Agent raised |
| Notifications | `list_notification_channels`                                    | Member                          | List channels                                                                                              |
| Notifications | `add_notification_channel`, `test_notification_channel`         | Super admin                     | Add and test channels                                                                                      |

External clients, e.g. VS Code `.vscode/mcp.json`, are set up step by step in [MCP setup](#mcp-setup) below.

### Fix agent — four servers created per run

| Server        | Tools                                                                                           | What they do                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ticket`      | `get_ticket`, `view_ticket_attachment`                                                          | The run's ticket snapshot and its screenshots / logs                                                                                               |
| `workspace`   | `list_files`, `read_file`, `search_code`, `write_file`, `edit_file`, `delete_file`, `show_diff` | Read and edit the cloned repository; path-guarded, protected paths refused, CRLF-tolerant edits                                                    |
| `sandbox`     | `get_toolchain`, `run_checks`, `run_command`                                                    | Run install / build / lint / test and other commands in the container (edit-only runs report "not run")                                            |
| `fix-control` | `submit_fix`, `request_clarification`                                                           | Finish with root cause, summary, acceptance-criteria mapping, regression tests, test steps and a 4–5 word commit title; or ask the user a question |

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

Click **Start** above the server entry, paste the token when asked, then in Copilot Chat (Agent mode) open the tools list: the 19 `sdlc-platform` tools appear. Try _"list my projects"_ or _"get ticket SCRUM-2"_.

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
| `prepared`                        | Contributors only: the checked fix is saved (patch + summary) and nothing is pushed; push it with `POST /runs/:id/push`                                                                 |
| `pushing`                         | The patch is saved first (so a failed push can be retried without the AI), then committed as `<TICKET>: <short title>` and pushed                                                       |
| `ready_for_test`                  | Chat message with test steps, emails / channels notified (ticket comments are not posted automatically)                                                                                 |
| `pr_raised` → `merged` / `closed` | After a Super admin raises the PR; merge and close come back through webhooks, or `close-pull-request`                                                                                  |
| `failed` / `cancelled`            | With a clear reason in the run log and chat; a later run for the same ticket reuses a saved, checked fix                                                                                |

Notifications (`fix_started`, `input_needed`, `fix_prepared`, `fix_ready`, `fix_failed`, `pr_raised`, `pr_merged`, `pr_closed`) are written to the requester's in-app inbox unless that event is disabled, and go to subscribed channels and, by email, to the person who started the run.

## Data model

| Area                         | Tables                                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity and teams           | `orgs` (teams), `users`, `team_memberships`, `org_invites`, `auth_sessions`, `oauth_states`, `email_tokens`, `rate_limits`                          |
| Integrations                 | `oauth_connections`, `projects`, `repositories`, `ticket_integrations`, `tickets`, `workspace_mcp_servers`                                          |
| Work                         | `chat_sessions`, `chat_messages`, `chat_attachments`, `agent_runs`, `run_events`, `jobs`                                                            |
| Notifications and compliance | `notification_channels`, `notifications`, `user_notifications`, `user_notification_preferences`, `webhook_events`, `audit_log`, `storage_deletions` |

To change the schema add a new `migrations/NNNN_name.sql`; never edit one that has been applied.

## Under the hood (quick notes)

- **Sessions:** 15-minute HS256 access JWT carrying the session id, checked against the database on every request; rotating httpOnly refresh cookie with reuse detection.
- **Secrets:** AES-256-GCM with a key ring; `npm run rotate-keys` re-encrypts after rotation; the key can come from Azure Key Vault.
- **Guardrails:** per-run token, time and tool-call caps; daily runs per user; a monthly token budget per team (HTTP 402 when used up).
- **Security headers:** `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, strict CSP, HSTS outside development, request body limits, strict CORS in production.
- **Observability:** request ids end to end (`X-Request-Id`, logs, jobs); Prometheus metrics for HTTP, runs, model tokens, chat turns, queue depth and jobs; a `withSpan()` hook for OpenTelemetry.
- **Resilience:** job heartbeats and leases, stale-job requeue, recovery of runs whose worker died, dead-letter jobs with `/ops/jobs` retry, resumable fix runs.
- **Retention:** expired tokens, sessions, OAuth states, unsent attachments, old run events and finished jobs are purged by the maintenance pass.

## Testing

```powershell
npm run typecheck --workspace sdlc-admin
npm test --workspace sdlc-admin                      # node:test; database tests use config.yaml's database
npx --workspace sdlc-admin tsx --test tests/team/team.test.ts   # one file
```

The fake model provider (`AGENT_PROVIDER=fake` or a `fake:<name>` model) streams `Echo: …` and can call tools, so chat and fix runs can be tested without an AI key; it refuses to run in production.

## Deployment

- `sdlc-admin/Dockerfile` builds the API (port 8000, non-root, migrations on startup). Mount `config/config.yaml` read-only at `/app/config/config.yaml` and/or pass settings as environment variables.
- Production checklist: `environment: production`, https `app.public_url`, explicit https `cors.origins`, `metrics.token`, a sandbox host that does not share the API's credentials (see [infra/README.md](../infra/README.md)).
