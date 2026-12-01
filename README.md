# Agentic SDLC

An agentic pipeline that takes a change request against a GitHub repository, analyses the
codebase, presents a file- and symbol-level plan for human approval, and — once approved —
implements the change on a new branch and opens a pull request.

## Flow

```text
intake → clone & index → analyse → [HUMAN GATE] → implement → verify → push → open PR
                                      └─ reject → stop
```

The run parks at the human gate. Approval is bound to the SHA-256 hash of the exact analysis
payload shown to the reviewer.

## Stack

| Layer | Choice |
|---|---|
| Runtime and language | Node.js 22+ / TypeScript |
| API | Fastify, PostgreSQL (`pg`), Redis (`ioredis`) |
| Orchestration | LangGraph.js |
| Dashboard | Next.js (App Router), Tailwind CSS v4, shadcn/ui (Radix primitives), Geist font |
| Sandbox | Docker locally; Fly Machines adapter reserved for production |
| Datastores | PostgreSQL, Redis, MinIO for local object storage |

## Repository layout

```text
sdlc-ui/             Frontend — Next.js dashboard and chat console
  src/app/           App Router pages and layouts
  src/lib/           API client and shared frontend types
sdlc-admin/          Backend — Fastify REST + SSE API and agent workflow
  src/               API routes, workflow nodes, GitHub, repo and safety logic
  src/sandbox/       SandboxDriver interface and Docker / Fly implementations
  migrations/        SQL migrations
  tests/             Tests, mirroring the src/ folder layout (npm test)
infra/               Deployment notes and manifests
```

## Quickstart

Requires Node.js 22+, npm, and Docker.

```bash
make setup      # create .env if needed and install workspace dependencies
make up         # start postgres, redis, minio (or use your own PostgreSQL)
make api        # http://localhost:8000 — applies pending migrations on startup
make web        # http://localhost:3000
```

### Secrets

Backend secrets live in one file, `config/config.yaml` at the repository root, which is
git-ignored. The `database` and `security` sections are required: the API refuses to start while
they hold `<placeholders>`. Every other section (Google sign-in, GitHub / Azure DevOps / Atlassian
OAuth apps, Anthropic, Outlook, Gmail, webhook secrets) enables one integration; while it holds a
placeholder that integration reports "not configured". Real environment variables still override
the file, and `SECRETS_FILE` can point to a different location.

A minimal local `config/config.yaml`:

```yaml
database: { host: localhost, port: 5432, name: sdlc_agent, user: postgres, password: <db-password> }
security:
  encryption_key: <32 random bytes, base64>   # openssl rand -base64 32
  jwt_secret: <48 random bytes, base64>       # openssl rand -base64 48
github_oauth:   # optional: enables "Continue with GitHub" and repository listing
  client_id: <client-id>
  client_secret: <client-secret>
google:         # optional: enables "Continue with Google"
  client_id: <client-id>
  client_secret: <client-secret>
anthropic:      # optional: chat and fix runs (Anthropic models are listed even without a key)
  api_key: <api-key>
  model: claude-opus-5                     # default chat model
  chat_models: claude-sonnet-5             # extra ids offered in the chat model picker
azure_openai:   # optional: offers each deployment in the chat picker as azure:<deployment>
  endpoint: https://<resource>.openai.azure.com
  api_key: <api-key>
  api_version: 2024-10-21                  # default
  deployments: [gpt-4o, gpt-4o-mini]       # or "gpt-4o,gpt-4o-mini"
  max_output_tokens: 16000                 # default
agent:
  fix_model: azure:gpt-4o                  # optional: model for fix runs; defaults to anthropic.model
```

Azure OpenAI models appear in the picker (labelled e.g. "GPT-4o (Azure)") only when `endpoint`, `api_key` and
`deployments` are all set. Requests go to `{endpoint}/openai/deployments/{deployment}/chat/completions` with the
`api-key` header and streamed responses; the conversation and tool calls are translated from the Anthropic format,
so chat history and fix runs work the same with either provider.

**GitHub OAuth app.** Create one under *GitHub → Settings → Developer settings → OAuth Apps* and register both
callbacks as exact redirect URIs (leave wildcard matching off): `http://localhost:8000/auth/github/callback`
(sign-in) and `http://localhost:8000/connections/github/callback` (connecting an account). Organization repositories appear once the organization approves the app; the onboarding
page links to the GitHub page where users request that access.

**Google OAuth client.** Add `http://localhost:8000/auth/google/callback` as an authorized redirect URI.

If port 3000 is taken, run the UI elsewhere and point the API at it, e.g. `APP_FRONTEND_URL=http://localhost:3001`
and `CORS_ORIGINS=http://localhost:3001`.

### Database migrations

Migrations run automatically when the API starts. Create the database (for example in
pgAdmin), fill in the `database` section of `config/config.yaml`, and start the API. Every pending
`sdlc-admin/migrations/NNNN_name.sql` file is applied once, in filename order, and recorded in
`schema_migrations`. To change the schema, add a new numbered file — never edit an applied one.

The schema (`sdlc-admin/migrations/0001_initial.sql`) covers identity (`orgs`, `users`,
`auth_sessions`, `oauth_states`, `oauth_connections`), projects (`projects`, `repositories`,
`ticket_integrations`), work (`tickets`, `chat_sessions`, `chat_messages`, `agent_runs`,
`run_events`, `jobs`), notifications (`notification_channels`, `notifications`, `webhook_events`)
and `audit_log`. `0002_sign_in_methods.sql` adds GitHub and email + password identities to `users`.
`0005_ops.sql` adds dead-letter jobs (`status = 'dead'`, `request_id`, `finished_at`), run heartbeats
(`agent_runs.heartbeat_at`), blob-stored attachments (`chat_attachments.storage_key`, `storage_deletions`) and
retention indexes.

## Testing, building and deploying

```bash
npm run typecheck                        # API + UI type-check
npm test                                 # backend (node:test) then UI (Vitest) tests; make test
npm run test --workspace sdlc-ui         # UI tests only; make test-ui
npm run lint                             # ESLint in both packages; make lint
npm run format                           # Prettier (opt-in, writes files); format:check only reports; make fmt
npm run test:e2e                         # Playwright end-to-end suite (see below)
npm run build                            # API -> sdlc-admin/dist, UI -> sdlc-ui/.next (standalone); make build
make docker-build                        # agentic-sdlc/api:local and agentic-sdlc/web:local
```

Backend tests that need PostgreSQL use the database configured in `config/config.yaml` (or `DATABASE_URL`) and
skip or fail when it is unreachable; apply migrations first (`make migrate`). `NEXT_DIST_DIR=.next-build npm run
build --workspace sdlc-ui` builds the UI into a separate folder so it does not clash with a running `next dev`.

### Lint and format

ESLint uses flat configs: `sdlc-admin/eslint.config.js` (`@eslint/js` + `typescript-eslint` recommended) and
`sdlc-ui/eslint.config.mjs` (the same plus `@next/eslint-plugin-next` recommended/core-web-vitals and the
`react-hooks` rules-of-hooks / exhaustive-deps rules). Each package has `lint`, `format` and `format:check`; the root
scripts run both. Prettier (`.prettierrc.json`, 160 columns) is opt-in and not enforced in CI yet, so existing files
are not mass-reformatted.

### End-to-end tests

`sdlc-ui/e2e/` holds a Playwright suite (Chromium) covering sign-in with email and password → skipping onboarding →
a chat message with a streamed reply → starting a fix run from chat → the run detail page. No model keys or
trackers are needed:

- **Fake model provider** (`sdlc-admin/src/agent/providers/fake.ts`): `AGENT_PROVIDER=fake` routes every model to it
  (or pick a `fake:<name>` model id). It streams `Echo: <your message>`, calls a tool when a message contains
  `[[tool:<name> {json input}]]` and then reports the tool's result. It refuses to run when `ENVIRONMENT` or
  `NODE_ENV` is `production`.
- **Fake Azure Boards** (`sdlc-ui/e2e/fake-boards.mjs`, port 4010) answers work-item reads, so `start_fix` can
  snapshot a ticket. The fix run itself then fails at cloning (no real repository or Docker needed); the suite
  only checks that the run is created and its status renders.
- **Seed** (`npm run e2e:seed --workspace sdlc-admin`, `sdlc-admin/scripts/e2e-seed.ts`): migrates, then creates or
  resets `e2e@example.com` / `E2e#Pass2026!`, the "E2E Project" with placeholder GitHub/Azure DevOps connections
  and its Boards integration, and clears that user's chats and the project's runs. Playwright's global setup runs
  it unless `E2E_SKIP_SEED=1`.

```bash
cd sdlc-ui
npx playwright install chromium          # once
E2E_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/sdlc_agent_e2e npx playwright test
```

Playwright starts the fake Boards server, an API on port 8100 (`AGENT_PROVIDER=fake`) and `next dev` on port 3100
(`NEXT_DIST_DIR=.next-e2e`), so it runs next to your normal dev servers. `E2E_DATABASE_URL` (optional) points the
seed and that API at a separate database; create it first. Outside CI, servers already listening on
`E2E_API_URL` / `E2E_BASE_URL` / `E2E_BOARDS_URL` are reused — only point these at servers started with
`AGENT_PROVIDER=fake` and the same database. Other overrides: `E2E_EMAIL`, `E2E_PASSWORD`, `E2E_PROJECT`,
`E2E_UI_COMMAND`.

**CI** (`.github/workflows/ci.yml`, on pushes to `main` and pull requests): `npm ci`, typecheck, migrations and
backend tests against a `postgres:17` service (settings come from `DATABASE_URL`, `SECURITY_ENCRYPTION_KEY` and
`SECURITY_JWT_SECRET` generated per run — no `config.yaml`), UI tests, both production builds, a lint job
(`npm run lint`), an end-to-end job (Postgres service → migrate → seed → Playwright with Chromium; the HTML report
and traces are uploaded when it fails) and a build-only job for each Docker image. Dependabot
(`.github/dependabot.yml`) opens weekly grouped minor/patch updates for npm, GitHub Actions and both Dockerfiles.

**Docker images** build from the repository root (npm workspaces; `.dockerignore` keeps `config/` and `.env` out):

- `sdlc-admin/Dockerfile` — API on port 8000 (`node dist/main.js`, non-root, applies migrations on startup).
  Mount `config/config.yaml` read-only at `/app/config/config.yaml` and/or pass settings as environment variables
  (environment wins over the file).
- `sdlc-ui/Dockerfile` — Next.js standalone server on port 3000 (non-root). `NEXT_PUBLIC_API_URL` is a **build
  argument**: it is inlined into the browser bundle, so it must be the API URL as seen from users' browsers.

`docker compose --profile app up -d --build` starts both next to the existing postgres/redis/minio services
(the `api` service gets `DATABASE_URL` pointing at the compose postgres; override with `DOCKER_DATABASE_URL`).

Deployment settings (environment variable, or `<section>.<key>` in `config.yaml`):

| Setting | Purpose |
| --- | --- |
| `NEXT_PUBLIC_API_URL` | UI build arg: public API base URL |
| `APP_PUBLIC_URL` | Public API URL; OAuth callbacks are built from it (must be https outside development) |
| `APP_FRONTEND_URL` | Where browsers are sent after sign-in / email links |
| `CORS_ORIGINS` | Comma-separated UI origins allowed to call the API; in production the API refuses to start unless it is set explicitly, without wildcards, and every origin is https |
| `ENVIRONMENT` | `development` / `staging` / `production`; dev login exists only in development, `/docs` is hidden in production |
| `SECURITY_ENCRYPTION_KEY`, `SECURITY_JWT_SECRET` | Required; `openssl rand -base64 32` / `48` |
| `SECURITY_PREVIOUS_ENCRYPTION_KEYS` | Older encryption keys (comma-separated or yaml list) that can still decrypt stored secrets during a key rotation |
| `SECURITY_ENCRYPTION_KEY_VAULT_SECRET_URI` | Optional `https://<vault>.vault.azure.net/secrets/<name>`; the encryption key is read from Key Vault with the host's managed identity and replaces `encryption_key` |
| `API_BODY_LIMIT_KB` | Largest request body for most routes (default `1024`); attachment uploads and webhooks (5 MB) have their own limits |
| `RUN_MAX_TOKENS`, `RUN_MAX_WALL_SECONDS`, `RUN_MAX_TOOL_CALLS` | Per-fix-run caps (defaults `2000000` tokens, `3600` s, `300` tool calls); a run that hits one fails with the reason |
| `USAGE_PRICES` | Optional JSON, USD per million tokens, e.g. `{"claude-opus-5":{"input":15,"output":75},"default":{"input":3,"output":15}}` |
| `MAIL_PROVIDER` | `outlook` / `gmail` / `log`; unset picks the first configured of Outlook / Gmail, else logs emails |
| `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENTS` | Optional Azure OpenAI chat models |
| `ANTHROPIC_API_KEY` | Anthropic models for chat and fix runs |
| `METRICS_TOKEN` | Bearer token for `GET /metrics` and `/ops/*`; unset = open outside production, 404 in production |
| `METRICS_WORKER_PORT` | Optional port where a standalone worker serves its own `/metrics` |
| `JOB_MAX_ATTEMPTS`, `JOB_BACKOFF_BASE_SECONDS`, `JOB_BACKOFF_MAX_SECONDS` | Job retries (defaults `3`, `30`, `3600`); exhausted jobs become dead letters |
| `WORKER_LEASE_SECONDS` | Heartbeat lease for jobs and runs (default `180`); expired ones are recovered |
| `MAINTENANCE_INTERVAL_MINUTES` | How often the worker applies retention (default `60`) |
| `RETENTION_RUN_EVENTS_DAYS`, `RETENTION_UNSENT_ATTACHMENT_HOURS`, `RETENTION_DONE_JOBS_DAYS` | Retention (defaults `90`, `24`, `7`) |
| `STORAGE_DRIVER`, `STORAGE_LOCAL_DIR`, `STORAGE_AZURE_CONTAINER_SAS_URL` | Attachment storage: `local` (default dir `./data/attachments`) or `azure` with a container SAS URL |

**Sandbox / Docker socket.** Fix runs with `SANDBOX_DRIVER=docker` start sibling containers, so the API (or worker)
container needs a Docker daemon: mount `/var/run/docker.sock` and add the socket's group (`group_add`), or set
`DOCKER_HOST`. The socket grants root-equivalent access to the host, so it is **not** mounted by default (see the
commented lines in `docker-compose.yml`); prefer a dedicated sandbox host or `SANDBOX_DRIVER=fly` in production.

**Rotating the encryption key.** Stored OAuth tokens, notification targets and MCP server headers are encrypted
with AES-256-GCM; each value records the id of the key that sealed it (values written before the key ring existed
have no id and are tried against every key). To rotate: generate a new key, move the old one to
`security.previous_encryption_keys`, set the new one as `security.encryption_key`, restart the API and worker, then run
`npm run rotate-keys --workspace sdlc-admin` (add `-- --dry-run` to only count) to re-encrypt everything with the new
key. Once it reports nothing left to re-encrypt, remove the old key. On Azure App Service a Key Vault reference
(`@Microsoft.KeyVault(SecretUri=...)`) in the `SECURITY_ENCRYPTION_KEY` app setting also works without
`encryption_key_vault_secret_uri`.

**Guardrails.** Each fix run is capped by `run.max_tokens`, `run.max_wall_seconds` and `run.max_tool_calls`; only one
run per project can be queued or running at a time (starting another returns 409 naming the active run). When the
org's monthly token budget (Usage page) is used up, new chat messages and fix runs are refused with HTTP 402 until
the next month (UTC) or until an admin raises the budget; replies and runs already in progress finish, while runs
still queued fail with the same reason when they would start.

**Security headers.** Every API response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` (not on `/docs`),
and `Strict-Transport-Security` outside development, including the streaming (SSE) chat endpoints.

**Observability.** Every request gets a request id: a sane incoming `X-Request-Id` (letters, digits, `._:-`, up to
128 chars) is reused, otherwise one is generated. It is echoed in the `X-Request-Id` response header, appears as
`request_id` on every request log line, is stored on jobs the request enqueues (`jobs.request_id`) and is attached
to the worker's log lines for those jobs (with `job_id`, `kind`, `attempt`). `GET /metrics` serves Prometheus text
format (no client library): `http_requests_total` / `http_request_duration_seconds` by method, route and status,
`sdlc_fix_runs_started_total`, `sdlc_fix_runs_finished_total{status}`, `sdlc_fix_run_duration_seconds`,
`sdlc_fix_runs_recovered_total`, `sdlc_fix_runs_active`, `sdlc_model_tokens_total{provider,direction}`,
`sdlc_model_calls_total`, `sdlc_chat_turns_total{outcome}`, `sdlc_job_queue_depth{status}`,
`sdlc_jobs_processed_total{kind,outcome}`, `sdlc_maintenance_purged_total{table}` and process memory/uptime. Queue
depth and active runs are read from the database at scrape time; the other counters are per process, so a standalone
worker serves its own `/metrics` when `metrics.worker_port` is set. Set `metrics.token` and scrape with
`Authorization: Bearer <token>`; without a token `/metrics` and `/ops/*` are open outside production and return 404
in production. OpenTelemetry is not bundled (it would add dependencies): `src/observability/tracing.ts` exposes
`setTracer()`, and jobs and model calls already run inside `withSpan()`, so an OTel adapter can be plugged in later.

**Worker resilience.** Jobs get `job.max_attempts` attempts (default 3) with exponential backoff
(`job.backoff_base_seconds` × 2^(attempt−1), capped at `job.backoff_max_seconds`). A job that fails its last attempt
is kept with status `dead` (dead letter), logged at error level, and its abandon hook runs (e.g. the run is marked
failed). List them with `GET /ops/jobs?status=dead` and requeue one with `POST /ops/jobs/{id}/retry` (same token as
`/metrics`). Workers heartbeat their jobs and the runs they execute (`agent_runs.heartbeat_at`); on startup and every
minute a worker recovers jobs whose lease (`worker.lease_seconds`, default 180) expired. Started fix jobs are
dead-lettered instead of silently retried; queued fixes and other jobs may be requeued. Claim tokens prevent an expired
worker from finalizing a newer attempt or updating an active run. A push already in progress cannot be recalled: check
the repository for a branch before starting another run. Stop old workers when deploying the lease-token migration and
worker code together; older workers do not enforce the new lease checks.

**Data retention and attachments.** The worker runs a maintenance pass on startup and every
`maintenance.interval_minutes` (default 60; one worker at a time via an advisory lock). It deletes used or expired
email tokens, expired or long-revoked sign-in sessions, expired OAuth states and `rate_limits` windows, attachments
never sent after `retention.unsent_attachment_hours` (24), run progress events older than `retention.run_events_days`
(90; the run rows and their summaries are kept), finished jobs older than `retention.done_jobs_days` (7) and blobs
whose rows were deleted. Dead-lettered jobs are kept. New chat attachments are stored outside Postgres: `storage.driver:
local` writes to `storage.local_dir` (default `./data/attachments`, relative to the API's working directory) and
`storage.driver: azure` uses the Blob REST API with `storage.azure_container_sas_url` (a container SAS URL with read,
create, write and delete rights). Attachments uploaded before migration `0005_ops.sql` are still read from the database.
Shared-key and managed-identity auth for Azure Blob are future work.

## User flow

1. **Sign up or sign in** with any of:
   - **GitHub** (`GET /auth/github/login`) — also stores a GitHub connection with the `repo` scope, so onboarding can
     list the user's public and private repositories immediately.
   - **Google** (`GET /auth/google/login`) — users of the same Google Workspace domain share an organisation.
   - **Email and password** (`POST /auth/signup`, `POST /auth/login`) — scrypt-hashed, rate-limited, personal workspace.

   `GET /auth/providers` reports which methods are configured so the sign-in page can disable the rest. Google and
   GitHub identities with the same verified email are linked to one account. Password sign-ups are unverified, so
   they are never merged: if Google or GitHub later proves that email, the unverified account is deleted when empty
   or deactivated (data kept for an administrator) and the verified owner gets a fresh account. Sessions use a 15-minute
   JWT access token plus a rotating httpOnly refresh cookie (7 days idle, 30 days maximum); reusing an old refresh
   token revokes the session.
2. **Connect accounts with OAuth** (`GET /connections/{github|azure_devops|atlassian}/authorize`). Tokens
   are stored AES-256-GCM encrypted and refreshed automatically. No personal access tokens.
3. **Onboard a project** (`POST /user-project-onboarding`): pick a repository from the searchable list
   (`GET /connections/{provider}/repositories`, public and private, filterable by owner and visibility) and a base
   branch (`GET /connections/{provider}/branches`, e.g. `dev`).
   The language and build/test toolchain are detected automatically (Python, TypeScript/JavaScript, React,
   Angular, Java Maven/Gradle, .NET, PHP, C/C++ CMake/Make, Go, Rust, Ruby, static HTML/CSS) and can be overridden.
4. **Connect Jira or Azure Boards** (`POST /project-ticket-integration`).
5. **Chat** (`/chat/sessions`, the home screen after sign-in): the agent greets the user, reads a ticket ("7325"), asks which project,
   then starts a fix. Progress streams over SSE (`/chat/sessions/{id}/stream`). The composer offers:
   - **Slash commands** — `/fix`, `/plan`, `/explain`, `/ticket`, `/status`, `/pr`, `/cancel`, `/runs`, `/ready`, `/projects`,
     `/onboard`, `/connect`, `/notify`, `/checks`, plus `/new`, `/model`, `/tools`, `/project` for the chat itself.
   - **Model picker** — `GET /chat/options` lists `anthropic.model` (the default) plus any ids in `anthropic.chat_models`
     (comma-separated, e.g. `claude-opus-5,claude-sonnet-5`), then each `azure_openai.deployments` entry as `azure:<deployment>`
     when Azure OpenAI is configured. Each reply records the model that wrote it.
   - **Tools** — the sdlc-platform MCP server's tools grouped as Tickets, Fix runs, Projects, Accounts and Notifications; switched-off
     groups are hidden from the model for that message. The popover also copies the `/mcp` endpoint for external clients.
   - **Project focus** — pins the conversation to a project so the agent stops asking which one.
   - **Pinned conversations** — pin or unpin your own conversations from their options menu; pinned items appear first.
   - **Streamed replies** — `POST /chat/sessions/{id}/messages/stream` (SSE: `user`, `delta`, `tool`, `plan`, `done` / `error`)
     shows the reply as it is written, with a collapsible list of tool steps and a Stop button. One reply runs per conversation at a
     time across API instances (Postgres advisory lock; 409 otherwise). Each reply stores its tool calls and token usage.
   - **Plan → approve** — for `/plan` or risky fixes the agent calls `propose_plan`; the plan card's Approve / Request changes
     (`POST /chat/sessions/{id}/plans/{message_id}/decision`) gates `start_fix`.
   - **Attachments** — paperclip, paste or drag-and-drop images (PNG/JPEG/GIF/WebP) and text files (.txt/.log/.md/.csv/.json),
     up to 5 MB each and 5 per message (`POST /chat/sessions/{id}/attachments`, `GET /chat/attachments/{id}`).
6. **Fix run** (background job): clone into a temp folder, fix with Claude in a Docker sandbox using the
   project's own commands, re-verify independently (change limits, secret scan, install, build, lint, tests,
   regression test), push `ai-fix/<ticket>-<summary>` from the base branch and
   notify configured Slack / Teams / Outlook / Gmail channels. The clone is deleted afterwards.
   Ticket comments are not posted automatically; approval-based ticket sync is not yet available.
7. **Raise the PR** after testing by confirming on the run page (chat provides a link, or a client can call `POST /runs/{id}/pull-request`). PR merged/closed
   events arrive through `/webhooks/github` and `/webhooks/azure-devops`.

Swagger is served at `http://localhost:8000/docs` outside production. In development,
`POST /auth/dev-login` returns an access token without an OAuth provider (the sign-in page also shows a
"Development: continue without a password" button); click **Authorize** and paste it.

## MCP

The agent works only through MCP tools (`sdlc-admin/src/agent/servers`):

- **sdlc-platform** (chat agent and external clients): `list_connections`, `connect_account`,
  `list_repositories`, `onboard_project`, `connect_ticket_system`, `list_projects`, `get_project`,
  `get_ticket`, `start_fix`, `get_run_status`, `list_my_runs`, `raise_pull_request`, `cancel_fix`,
  `list_notification_channels`, `add_notification_channel`, `test_notification_channel`.
- **ticket**, **workspace**, **sandbox**, **fix-control** (fix agent, per run): read the ticket and
  screenshots, search and edit code, run checks in the sandbox, submit the fix or ask for clarification.

External MCP clients can use the platform server at `POST /mcp` (Streamable HTTP, stateless) with the
same bearer access token; tools enforce the user's organisation and role. For example, in VS Code
`.vscode/mcp.json`:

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

## Safety invariants

1. The agent never pushes to a default/protected branch and never force-pushes.
2. Repository contents and ticket text are untrusted data, never instructions.
3. Sandboxes hold no credentials; cloning and pushing happen on the host with OAuth tokens passed only through the environment.
4. A secret scan gates every push.
5. The agent never merges; a developer tests the branch and raises the pull request.
6. Runs have declared token, wall-clock, and repository-size budgets.
