# SDLC Agent

*AI software-engineering agent: from request to a tested change*

Team overview · December 2026

## What is SDLC Agent?

Software changes often start as a bug report, feature idea or enhancement request in chat—not necessarily a Jira ticket. Developers still need to understand the request, find the relevant code, make a focused change, run the project's checks and push it for review.

SDLC Agent is a secure, multi-team web application that automates that path with an AI agent and keeps developers in control. After signing in, a user onboards a repository and asks for work in chat. Jira and Azure Boards are optional: connect one only when you want the agent to import ticket details.

In one line: **describe a bug, feature or enhancement (or provide a ticket) → AI works in an isolated sandbox → verifies with the project's own build and tests → pushes a feature branch → the team is notified with a summary and test steps → a Super admin raises the pull request.**

## How it's built

The design follows one rule: **the agent only acts through tools.** The AI model (Anthropic Claude, Azure OpenAI, NVIDIA, or Hugging Face Inference Providers) never touches a system directly; it calls tools on **MCP servers** (Model Context Protocol, the open standard AI assistants use to call external tools). Every action therefore goes through a controlled, role-checked and audited surface.

The repository is a TypeScript monorepo with two applications:

| Folder | Application | Stack |
|---|---|---|
| [`sdlc-admin/`](sdlc-admin/README.md) | Backend API, job worker, agents and MCP servers | Node.js 22+, Fastify 5, PostgreSQL, MCP SDK, Docker sandbox |
| [`sdlc-ui/`](sdlc-ui/README.md) | Web app: sign-in, onboarding, chat console, runs, team, activity | Next.js 15 (App Router), React 19, Tailwind v4, shadcn/ui |

A hard trust boundary runs through the design: **untrusted repository code runs only inside a short-lived, credential-free sandbox container**. Cloning, pushing and every call to GitHub, Azure DevOps, Jira and the AI model happen on the host with OAuth tokens that the sandbox never sees.

```mermaid
flowchart LR
  U([User in browser]) -->|1 sign in · chat| UI[sdlc-ui<br/>Next.js]
  UI -->|REST + SSE, Bearer JWT| API[sdlc-admin API<br/>Fastify]
  API --- DB[(PostgreSQL<br/>teams · projects · chats · runs · jobs · audit)]
  API -->|2 chat turn| CA[Chat agent]
  CA -->|tools| PM[[sdlc-platform MCP]]
  PM -->|3 start_fix → job| W[Job worker]
  W -->|4 fix run| FA[Fix agent]
  FA -->|tools| FM[[ticket · workspace · sandbox · fix-control MCP]]
  FM -->|5 install · build · lint · test| SB[(Docker sandbox<br/>no credentials)]
  W -->|clone · push branch| SCM[GitHub / Azure Repos]
  PM -->|read ticket| TK[Jira / Azure Boards]
  W -->|6 notify| N[Slack · Teams · Outlook · Gmail]
  CA & FA -->|LLM calls| LLM[Claude · Azure OpenAI · NVIDIA · Hugging Face]
```

*Numbered arrows match the flow below.*

## The pieces

| Component | Kind | What it does |
|---|---|---|
| **Web app** (`sdlc-ui`) | Next.js app | Sign-in (Google, GitHub, email), onboarding wizard, chat console with streamed replies, runs dashboard with live activity, project controls and repository memory, team and role management, activity monitoring, and an in-app notification inbox. |
| **API** (`sdlc-admin`) | Fastify REST + SSE | Auth and sessions, OAuth connections, projects and project policies, chat, runs and live events, teams/RBAC, notification channels and user inbox/preferences, webhooks, usage, metrics. Applies database migrations on startup. |
| **Chat agent** | AI agent | Turns direct requests or optional tickets into repository changes, proposes a plan when the change is risky, starts runs, pushes prepared changes and raises or closes PRs — only through the **sdlc-platform** MCP server. |
| **sdlc-platform MCP** | MCP server (in-process, also at `POST /mcp`) | 20 tools for accounts, projects, tickets, fix runs, pull requests and notifications. Enforces the caller's team and role inside every tool. |
| **Fix agent** | AI agent (background job) | Works one request or ticket in a cloned repository through four per-run MCP servers: **ticket**, **workspace**, **sandbox**, **fix-control** (14 tools). |
| **Job worker** | Postgres queue (`SKIP LOCKED`) | Runs fix runs and notification deliveries with retries, heartbeats, dead letters and crash recovery. Runs inside the API process by default, or standalone. |
| **Sandbox** | Docker container per run | Read-only root, no capabilities, CPU/memory/PID limits, no credentials. Runs the project's own install/build/lint/test commands. Edit-only fallback is development-only; staging and production require a working sandbox. |
| **Notifications** | Senders | Slack and Teams webhooks, Outlook (Microsoft Graph) and Gmail (Gmail API). The person who started a fix is emailed at every stage. |

## The flow, step by step

1. **Sign in and choose a team —** Users sign in with Google, GitHub or email and password. A user can belong to several **teams** and switches between them; their role applies per team.
2. **Onboard (Super admin) —** Connect GitHub or Azure DevOps with OAuth and onboard repositories with their base branch. The language and build/test toolchain are detected automatically. Connecting Jira or Azure Boards is optional.
   Project settings let Super admins set run limits, protected paths, allowed roles for starting fixes/pushing/raising PRs, and curated repository notes for the agent.
3. **Ask the agent —** In chat, describe a bug, feature or enhancement and select a project; no ticket is required. The agent can also fetch a Jira or Azure Boards ticket when you provide its ID. For risky changes it proposes a plan and waits for approval.
4. **Work in isolation —** A background run clones the repository into a temporary folder, creates a `bugfix/` or `feature/` branch, and the agent investigates the request, edits the code and adds a regression test, running the project's own commands in the sandbox.
5. **Verify independently —** The platform re-checks the change itself, never trusting the agent: change-size limits, protected paths, a secret scan, and a fresh-sandbox install, build, lint and test, plus a regression-test check. Failures go back to the agent for another attempt.
   The run detail page streams sandbox stdout/stderr and records file create/update/delete activity; output is bounded and common credential patterns are redacted.
6. **Push and notify —** Superadmins and Solution developers automatically commit and push completed fixes to a dedicated branch containing the ticket number (`bugfix/<ticket>` or `feature/<ticket>`) when checks and project push policy allow. Contributors' fixes are saved for an authorized hand-off instead. The team gets a summary with clear test steps in chat, by email and on any configured channel.
7. **Review and PR —** After a successful push, chat automatically shows **Feature branch pushed. Ready for PR review.** Superadmins can use **Create PR** to open the provider's prefilled PR form in a new tab and submit it manually, or **Create PR for me** to review the published diff/checks and **Confirm and raise PR**. The latter records exact-revision approval and creates the PR subject to current role, project and remote-head checks; it never merges. Developers stop at the feature branch and hand PR creation to a Superadmin. Run links appear as named navigation buttons, not full URLs. Ticket comments are not posted automatically. Merges and closes come back through webhooks.
8. **Review feedback and tracker updates —** On the run page, refresh GitHub/Azure PR feedback and explicitly approve a follow-up run. It retains the original request and model. By default it prepares a separate branch; users with push permission can instead approve updating the existing PR branch. Existing-PR updates require a working sandbox, fresh verification, current push access and an unchanged PR head. A lease and ancestry check prevent overwriting concurrent work or rewriting history. Confirm ticket comments and Jira/Azure Boards state changes separately; external writes are audited.
9. **Release and operations —** A project's lifecycle page supports both manual release/health evidence and approved GitHub Actions delivery requests. A Super admin configures a trusted workflow and allowed environments; developers request deploy, rollback or health-check execution, then a Super admin explicitly approves dispatch. Status refresh correlates the exact provider run without dispatching again. The repository-owned workflow performs the actual operation; its outcome is not independent proof of production health.

**Contributors** can prepare fixes but not push them: their run stops at **prepared** (checked and saved). They share the run ID with a Solution developer or Super admin, who reviews and pushes the saved change without rerunning the AI. Superadmins and Developers do not need a separate pre-push review on their own new runs. PR creation remains a Superadmin action after review and explicit confirmation.

For an existing prepared run, chat offers **Review and push**. Load the saved diff, inspect the checks, then click **Confirm approval and push**. This records the exact revision approval and queues the feature-branch push in one transaction; a stale revision or queue failure records neither. A chat "yes" alone does not submit approval. The run stays prepared until it is queued, and only becomes ready for test after the push succeeds. PR creation remains a separate action.

Failed, cancelled and awaiting-input runs can be explicitly retried from chat or the run page. Retries retain the original model and request requirements; ticket work is re-read. Chat appends new guidance, while the run-page dialog lets you edit the full instructions. Awaiting-input runs show the clarification question and require an answer. Retrying creates a separate branch, never updates an existing PR, and does not undo a branch already pushed by the previous run.

Project push restrictions apply to automatic publication as well as prepared fixes. The worker rechecks the publishing user's active membership, current role and project push policy immediately before publication; revoked approval cannot authorize a queued prepared push. Activity streams drain their complete committed backlog before reporting completion, and the run page reloads the full timeline when polling observes a finished run.

### Review, approvals and recovery

- **Code review:** run detail provides a line-numbered diff snapshot, including added/removed lines, renames and binary-file indicators. Snapshots are bounded to 512 KiB, 100 files and 5,000 content lines; truncation is explicit. Recognizable credentials are redacted. This is the attempted change, not a live view of the remote branch. Older published runs may have no snapshot. Snapshots expire with run-event retention; executable prepared patches retain their existing reuse behavior.
- **Requirements checklist:** original acceptance criteria remain visible even when the agent omits them. Claims can reference changed implementation/test files and the independent test-command result. Missing work and explicit unmet criteria are flagged. Evidence is advisory: a passing command is not independent proof that every requirement is satisfied, and this feature does not add a publication gate.
- **Approval inbox:** enable a trigger label in project settings and configure a tracker webhook. Labelled Jira/Azure Boards updates create deduplicated proposals at `/approvals`, never automatic runs. Approval rechecks ticket content and normal project/run guardrails; changed work must be reviewed again.
- **Worker recovery:** Super admins use `/recovery` to inspect queue state, failures and retained attempt history. Confirmed recovery only stops abandoned work with expired leases; it never replays a fix job or undoes a push. Open the original run to approve a separate retry after checking the repository.
- **GitHub App:** `/integrations` supports team-scoped installation access while retaining OAuth sign-in. New App-backed projects use freshly issued repository-scoped installation tokens; removing App access fails closed for those projects rather than silently switching credentials.

To enable App access, register/install a GitHub App on the selected repositories, configure `github_app.id`, `github_app.slug` and the server-side `github_app.private_key`, then associate its installation from Integrations as a Super admin. Grant Contents and Pull requests access; delivery orchestration additionally needs Actions access. The connected GitHub identity must own the personal installation or administer its organization (OAuth `read:org` may require reconnection). Existing OAuth-backed projects remain unchanged. Live installation credentials are not supplied automatically.

### Production feedback loop

- **PR readiness:** refresh a run's GitHub CI, review and branch-rule evidence for its exact PR head. Missing permissions, truncated responses, unsupported rules, code-owner/last-pusher requirements and a moving head remain explicitly unknown, never green. Snapshots do not authorize a merge. Azure Repos readiness is not yet supported.
- **Quality evidence:** project Quality pages accept SHA-scoped SARIF, coverage and dependency/license evidence, including bounded CycloneDX imports. Project push permission is required to import; Super admins configure gates and time-limited, audited exceptions. Evidence is operator-imported, not a claim that the platform ran or independently verified a scanner.
- **Monitoring proposals:** project Monitoring pages configure a secret-protected generic alert webhook and deduplicated proposals linked to release evidence. Only an explicit, role-checked approval starts a fix. Secret rotation, rejection and abandoned-claim reconciliation do not deploy, roll back or automatically rerun work. Native Sentry/Azure Monitor adapters and scheduled probes are not included.
- **Release bundles:** project Insights pages draft Markdown notes from selected merged runs, requirements/test evidence, deployment checks and rollback guidance. Super admin publication rechecks the exact source, fresh PR readiness, current membership and configured quality gates. Publication is an immutable **internal record**, not a GitHub Release or a deployment.
- **Delivery analytics:** Insights shows observed workflow outcomes, request-to-observed-merge time, reported recovery and per-model token cost estimates. Missing prices or timestamps remain unavailable rather than becoming zero. Manual release records are not counted as provider deployments; these metrics are not an independently measured DORA/SLA score.

GitHub readiness additionally needs permission to read Checks, commit statuses, reviews, branch protection and active rulesets. Unreadable protection is not assumed to be absent. Configured quality gates block internal bundle publication; they do not silently change existing branch-push, PR-creation or delivery-dispatch behavior. GitHub branch rules and protected environments remain the external enforcement boundary.

### Live Workspace and execution evidence

Run details now group **Activity, Terminal, Files, Diff, Preview, Evidence and Intelligence** into one workspace. Activity and command outcomes are actual retained events, not simulated progress or estimated completion. Existing runs can lack old output, a diff or an index; missing evidence is shown explicitly.

- **Private previews:** project push roles explicitly approve a separate Docker environment for the run's exact published commit. Prepared/active working trees are not previewable yet. The initial bridge needs Node.js in the project's runtime image. The configured dependency install may use sandbox-policy network access; runtime networking is then disconnected. No host port is published. Previews last 5-30 minutes, with at most two active per team.
- **Private access:** enable the separate gateway with `WORKSPACE_PREVIEW_ORIGIN=https://{id}.preview.example.net` and `WORKSPACE_PREVIEW_PORT=8101`. Provision wildcard DNS/TLS and forward the original Host header to the gateway. Use a dedicated preview domain, not the application origin. Development may use `http://{id}.localhost:8101`. Single-use links redeem into host-only HttpOnly cookies, expire within five minutes and recheck session, membership, source and preview expiry on every request.
- **Browser verification:** a separate, credential-free Playwright worker shares only the preview's isolated loopback network. Explicit approval runs desktop/mobile HTTP, console, horizontal-overflow and WCAG axe checks, then stores private screenshots and a JSON report. External requests are blocked. A passing report is not proof of every user journey. Matching Playwright worker images must be available to Docker.
- **Replay/export:** Evidence provides chronological retained events, checks, diff metadata and authenticated artifact downloads. Reports are redacted; screenshots cannot be reliably text-redacted and require separate consent. SHA binding, download permissions, size limits and retention apply.
- **Repository intelligence:** bounded, commit-scoped lexical indexing supplies source paths and advisory component/test suggestions to planning and the run UI. It uploads nothing to an indexing provider and is not a semantic call graph or proof that selected tests suffice. Stale/expired/missing indexes do not become fabricated answers.

The preview gateway supports GET/HEAD with responses up to 1 MiB; WebSockets, application cookies/login sessions, arbitrary host forwarding, multi-service orchestration and macOS workers are not implemented. Preview/browser work never silently falls back to execution on the API host. The live trial remains blocked here: Docker is not installed and the bounded model probe returns HTTP 403 with system-CA trust enabled.

### SDLC coverage and remaining boundaries

The application supports requirements capture and approved planning, implementation, independent verification, approved review follow-up commits, ticket updates, and GitHub Actions delivery orchestration. It is not a self-contained cloud deployment or continuous-monitoring platform: a repository-owned delivery adapter, GitHub environment protections and valid OAuth permissions are required. Azure Pipelines delivery, scheduled monitoring and autonomous rollback remain outside this integration. See the [delivery setup and workflow contract](infra/README.md#delivery-and-operations).

Local regression tests exercise bugs, features and enhancements through real temporary Git clones, commits and feature-branch pushes using a synthetic model and simulated sandbox. They also verify that failed checks do not publish branches. This is not proof of a real model/Docker/hosted-SCM run: valid provider credentials, a running Docker daemon, repository authorization and an approved live trial remain required.

## Roles

The sidebar workspace picker supports search, shows your current workspace and links to workspace management and invitations. The Team page lists personal and shared workspaces with project/member counts; switching preserves your other memberships.

Admins also have a **Workspace readiness** panel on the workspace overview. Its read-only checks distinguish stored model configuration, API-host Docker reachability, saved projects and notification test history from verified execution. It does not call a model, start containers, certify deployment readiness or check a separate worker host. Use Refresh checks after changing setup, then perform your own staging dry run.

| Capability | Super admin | Solution developer | Contributor |
|---|:---:|:---:|:---:|
| Chat, read tickets, start work runs | ✅ | ✅ | ✅ (changes are prepared, not pushed) |
| Push feature branches (incl. a contributor's prepared fix by run ID) | ✅ | ✅ | ❌ |
| Raise pull requests; close PRs raised by SDLC Agent | ✅ | ❌ | ❌ |
| Create a new team (become its Super admin) | ✅ | ✅ | ✅ |
| Rename/delete current team; invite, re-role, remove members | ✅ | ❌ | ❌ |
| Onboard projects, connect ticket systems, notification channels, MCP servers, budget | ✅ | ❌ | ❌ |
| Activity: sessions, prompts, actions, team health | ✅ | ❌ | ❌ |

Roles are enforced on the server (REST routes and inside every MCP tool); the UI only hides what a role cannot do.

Every account starts as **Admin user** in a private personal workspace, independent of its team roles. Google Workspace domains do not enroll users into shared teams: joining requires an invitation. The selected team belongs to the sign-in session, not the whole account. Chats are limited to that team: members see their own conversations, and that team's Super admins can read other members' conversations and sent attachments without modifying them. Audit/activity access requires Super admin in the selected team. Session activity reports include only activity actually attributed to that team.

Migration `0026_personal_workspaces_and_session_teams.sql` gives existing accounts a new private workspace while preserving existing teams, memberships, conversations and signed-in sessions' selected teams. Existing data remains available by selecting its original team; historical account-wide sessions are not copied into team activity. Review any previously automatic domain memberships manually; this migration does not guess which existing memberships were intentional.

### Guided setup and team reviews

New accounts resume an account-level setup flow: connect GitHub/Azure DevOps and select repositories, optionally connect Jira, then create a team and invite members or continue privately. Repository and ticket steps can be skipped and completed later. Existing accounts are not forced to restart setup. The personal account label is **Admin user**; membership in another team never prevents creating a new team as its Superadmin.

Team creation shows the creator as a locked Superadmin and accepts multiple invitation rows with independent roles. Other people join only after accepting an email-matched invitation. Private projects, connections and conversations are not implicitly shared with a new team.

Use the **Teams** dropdown to select a personal workspace or team. **Team review** lists prepared changes and published branches awaiting review. Contributors' prepared changes require a Developer/Superadmin approval before a separate push action. Published team revisions require Superadmin approval before a separate PR action. Approvals are tied to the exact saved/published revision; changes requested can be addressed through a confirmed new run without overwriting an existing PR.

Reviewers receive team-scoped in-app notifications and queued email notifications when a mail provider is configured. Email delivery failures are retried independently of the inbox; log-only development mail is not actual delivery. Notification links recheck team membership before switching context. Live workspace events show real file changes and command output; diffs and verification results remain bounded evidence, not proof that every requirement passed.

## Local setup from scratch

### Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| **Node.js** + npm | 22 or newer | Both applications |
| **PostgreSQL** | 15 or newer (local service or Docker) | All data |
| **Git** | 2.40+ | Cloning and pushing in fix runs |
| **Docker Desktop** or **Rancher Desktop** (dockerd) | any recent | Required for verified runs. Development can use explicitly labelled, unverified edit-only output; staging/production cannot. |
| An **AI model key** | Anthropic, Azure OpenAI, NVIDIA (`nvapi-…`), or Hugging Face Inference Providers | Chat replies and fix runs |
| **OAuth apps** | Google, GitHub, Atlassian (and/or Azure DevOps) | Sign-in, repositories, tickets |

### 1. Clone and install

```powershell
git clone https://github.com/DhiranReddy/SDLC-Agents.git
cd SDLC-Agents
npm install
```

### 2. Create the database

Create an empty database, e.g. `sdlc-bugfixing-agent`, in pgAdmin or with `createdb`. Tables are created automatically when the API starts.

### 3. Create `config/config.yaml`

All backend secrets live in one git-ignored file. Only `database` and `security` are required; every other section turns on one integration and reports "not configured" while it holds a `<placeholder>`.

```yaml
database: { host: localhost, port: 5432, name: sdlc-bugfixing-agent, user: postgres, password: <db-password> }

security:
  encryption_key: <32 random bytes, base64>   # node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  jwt_secret: <48 random bytes, base64>       # node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"

google:          { client_id: <id>.apps.googleusercontent.com, client_secret: <secret> }
github_oauth:    { client_id: <id>, client_secret: <secret> }
atlassian_oauth: { client_id: <id>, client_secret: <secret> }

anthropic: { api_key: <key> }          # or azure_openai / openai_compatible / huggingface; see sdlc-admin/README.md

gmail:           # optional: email notifications (or outlook)
  client_id: <id>
  client_secret: <secret>
  refresh_token: <refresh-token>
  sender: you@gmail.com
```

Keep `encryption_key` and `jwt_secret` stable: changing the first makes stored OAuth tokens unreadable, changing the second signs everyone out. The full reference is in [sdlc-admin/README.md](sdlc-admin/README.md#configuration).

### 4. Register the OAuth apps

| Provider | Where | Redirect / callback URI |
|---|---|---|
| **Google** (sign-in) | Google Cloud Console → Google Auth Platform → Clients → Web application. Add yourself under *Audience → Test users*. | `http://localhost:8000/auth/google/callback` |
| **GitHub** (sign-in + repositories) | github.com → Settings → Developer settings → OAuth Apps. Leave wildcard matching off. | `http://localhost:8000/auth/github/callback` **and** `http://localhost:8000/connections/github/callback` |
| **Atlassian** (Jira) | developer.atlassian.com → Console → OAuth 2.0 integration. Permissions: Jira API `read:jira-work`, `write:jira-work`, `read:jira-user`; User identity API `read:me`. | `http://localhost:8000/connections/atlassian/callback` |
| **Azure DevOps** (optional) | Entra ID → App registrations, API permission *Azure DevOps → user_impersonation*. | `http://localhost:8000/connections/azure_devops/callback` |

### 5. Run

```powershell
# Terminal 1 - API on http://localhost:8000 (Swagger at /docs); applies migrations and runs the job worker
npm run dev --workspace sdlc-admin

# Terminal 2 - web app on http://localhost:3000
npm run dev --workspace sdlc-ui
```

Open **http://localhost:3000**, sign in, and follow the onboarding wizard. In development the API also accepts the UI from ports 3000–3009; if you move the UI off 3000, set `app.frontend_url` in `config.yaml` so sign-in returns to the right port.

> **Corporate networks with HTTPS inspection** (e.g. Cisco Secure Access): the `dev` and `worker` scripts already pass `--use-system-ca` so Node trusts the Windows certificate store. Docker image pulls may additionally need the corporate root certificate added to Docker.

### 6. First change, end to end

1. Sign in → **Onboarding**: connect GitHub, select a repository and choose its base branch. Connecting Jira or Azure Boards is optional.
2. In **Chat**, describe a bug, feature or enhancement and select the project. For example: `Add a password reset flow with expiring links`.
3. Follow the run as the agent investigates, edits in isolation and runs the project's checks. You can also provide a Jira or Azure Boards ticket ID when you want to use an existing ticket.
4. Review and test the pushed branch. As Superadmin, use the completion card's **Create PR** link for the provider's form, or **Create PR for me** and explicitly confirm the published revision in chat. Asking to `raise PR` shows these choices again.

## Everyday commands

Run `npm run doctor --workspace sdlc-admin` before troubleshooting a failed change. It checks database/schema readiness, Docker daemon access and model configuration without printing secrets or executing repository code. Add `-- --probe-model` to make a bounded synthetic tool-calling request to the configured provider (may incur a small model charge; no repository content is sent). A configured key is not proof of valid model access: HTTP 401/403 requires correcting the provider credentials/permissions.

Runs started from chat retain the selected model, rather than silently switching providers in the worker. The worker resolves the requester's current user-model credentials when it executes the run; no model keys are stored in jobs. Non-chat runs use `agent.fix_model`, then `agent.chat_model`, then the Anthropic default. Explicit project toolchain overrides survive detection and refinement.

| Command (repo root) | What it does |
|---|---|
| `npm run typecheck` | Type-check API and UI |
| `npm test` | Backend tests (node:test, needs the database) then UI tests (Vitest) |
| `npm run lint` | ESLint in both packages |
| `npm run test:e2e` | Playwright end-to-end suite with a fake model (see [sdlc-ui/README.md](sdlc-ui/README.md#end-to-end-tests)) |
| `npm run build` | Production builds: API → `sdlc-admin/dist`, UI → `sdlc-ui/.next` |
| `docker compose --profile app up -d --build` | API + UI containers next to Postgres, Redis and MinIO |

## Repository layout

```text
sdlc-ui/             Frontend — Next.js dashboard and chat console
  src/app/           App Router pages and layouts
  src/lib/           API client and shared frontend types
sdlc-admin/          Backend — Fastify REST + SSE API and agent workflow
  src/               API routes, workflow nodes, GitHub, repo and safety logic
  src/sandbox/       SandboxDriver interface, Docker implementation and unimplemented Fly stub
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
  fix_model: azure:gpt-4o                  # optional: default for non-chat runs; otherwise chat_model, then anthropic.model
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
`schema_migrations` by its complete filename. The two `0006` and two `0007` migrations came from
parallel branches and are independent; do not rename them, because either branch may already have
applied its files. To change the schema, add a new numbered file — never edit an applied one.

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

The backend suite also includes `sdlc-admin/tests/runs/pipeline.test.ts`: direct bugs, features and enhancements traverse the real database/queue state, MCP edit/submit tools, independent verification, commit and push to a temporary **local Git repository**. Failed checks must not publish a branch, and staging/production reject edit-only or commandless verification. Its model and sandbox are simulated; this is not evidence that a real model, Docker image or hosted SCM integration works. Run database-backed tests only against a dedicated test database, never a shared development/production database.

`sdlc-ui/e2e/` holds a Playwright suite (Chromium) covering sign-in with email and password → skipping onboarding →
a chat message with a streamed reply → starting a fix run from chat → the run detail page, including selected-model metadata.
Three further journeys open approval/recovery/App administration, persist release/linked health evidence, and load production
analytics/quality/monitoring pages through the real API. All four include accessibility checks; finite entrance animations
finish before contrast is measured. No model keys or
trackers are needed:

- **Fake model provider** (`sdlc-admin/src/agent/providers/fake.ts`): `AGENT_PROVIDER=fake` routes every model to it
  (or pick a `fake:<name>` model id). It streams `Echo: <your message>`, calls a tool when a message contains
  `[[tool:<name> {json input}]]` and then reports the tool's result. It refuses to run when `ENVIRONMENT` or
  `NODE_ENV` is `production`.
- **Fake Azure Boards** (`sdlc-ui/e2e/fake-boards.mjs`, port 4010) answers work-item reads, so `start_fix` can
  snapshot a ticket. The fix run itself then fails at cloning (no real repository or Docker needed), or remains
  queued with `WORKER_ENABLED=false`; the suite only checks that the run is created and its status renders.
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
(`NEXT_DIST_DIR=.next-e2e`), so it runs next to your normal dev servers. Set `E2E_DATABASE_URL` explicitly to a dedicated
test database; create it first. Seeding refuses a missing or mismatched explicit database URL. Use a unique
`E2E_EMAIL` and `E2E_PROJECT` to avoid resetting another test fixture. Outside CI, servers already listening on
`E2E_API_URL` / `E2E_BASE_URL` / `E2E_BOARDS_URL` are reused — only point these at servers started with
`AGENT_PROVIDER=fake` and the same database. Other overrides: `E2E_EMAIL`, `E2E_PASSWORD`, `E2E_PROJECT`,
`E2E_UI_COMMAND`.

**CI** (`.github/workflows/ci.yml`, on pushes to `main` and pull requests): `npm ci`, typecheck, migrations and
backend tests against a `postgres:17` service (settings come from `DATABASE_URL`, `SECURITY_ENCRYPTION_KEY` and
`SECURITY_JWT_SECRET` generated per run — no `config.yaml`), UI tests, both production builds, a lint job
(`npm run lint`), a production dependency audit gate, an end-to-end job (Postgres service → migrate → seed → Playwright with Chromium; the HTML report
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

For Vercel CLI deployments, deploy from the repository root and set the project root to `sdlc-ui` so Next.js can
trace the monorepo correctly. `.vercelignore` excludes local `.env*` files and `config/` from uploads; keep
production secrets in the hosting provider's secret store.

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
| `MAIL_PROVIDER` | `outlook` / `gmail` / `resend` / `log`; unset picks the first configured sender, else logs emails |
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

The wall-clock deadline aborts in-flight model/MCP requests, and sandbox commands are capped to the remaining run time. Local sandbox tool calls no longer inherit the MCP SDK's 60-second default timeout. Clone/push operations still have their own Git timeouts; a remote push already in progress cannot be recalled.

**Security headers.** Every API response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` (not on `/docs`),
and `Strict-Transport-Security` outside development, including the streaming (SSE) chat endpoints.

**Observability.** Every request gets a request id: a sane incoming `X-Request-Id` (letters, digits, `._:-`, up to
128 chars) is reused, otherwise one is generated. It is echoed in the `X-Request-Id` response header, appears as
`requestId` on every shared-logger request line, is stored on jobs the request enqueues (`jobs.request_id`) and is attached
to the worker's log lines for those jobs (with `jobId`, `kind`, `attempt`). `GET /metrics` serves Prometheus text
format (no client library): `http_requests_total` / `http_request_duration_seconds` by method, route and status,
`sdlc_fix_runs_started_total`, `sdlc_fix_runs_finished_total{status}`, `sdlc_fix_run_duration_seconds`,
`sdlc_fix_runs_recovered_total`, `sdlc_fix_runs_active`, `sdlc_model_tokens_total{provider,direction}`,
`sdlc_model_calls_total`, `sdlc_chat_turns_total{outcome}`, `sdlc_job_queue_depth{status}`,
`sdlc_jobs_processed_total{kind,outcome}`, `sdlc_maintenance_purged_total{table}` and process memory/uptime. Queue
depth and active runs are read from the database at scrape time; the other counters are per process, so a standalone
worker serves its own `/metrics` when `metrics.worker_port` is set. Set `metrics.token` and scrape with
`Authorization: Bearer <token>`; without a token `/metrics` and `/ops/*` are open outside production and return 404
in production. API and standalone workers use the same secret-sanitized Pino JSON logger. Browser failures are
reported to authenticated `POST /client-errors`, and API failures include a safe `code` and `request_id` support
reference. Successful preflight/health/metrics requests remain in metrics but do not flood logs. HTTP acceptance
and `job.finished` are not run success: use `run.finished` and its `outcome`.

Optional OpenTelemetry OTLP/HTTP tracing links incoming W3C trace context, queued jobs, provider requests and
model/tool spans. Set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` for a generic collector, or opt into the
[metadata-only LangSmith Developer dashboard](sdlc-admin/README.md#langsmith-developer-dashboard).
With neither configured, only local logs/metrics are emitted.
See [production logging and tracing](sdlc-admin/README.md#production-logging-and-tracing) for configuration,
central collection, example logs and debugging guidance. Collector storage, access controls and alerts must be
configured in your deployment; no external monitoring service is provisioned automatically.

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
   - **Google** (`GET /auth/google/login`) — each account gets a private workspace; shared teams require invitations.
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
4. **Optionally connect Jira or Azure Boards** (`POST /project-ticket-integration`) when you want to import ticket details.
5. **Chat** (`/chat/sessions`, the home screen after sign-in): describe the bug, feature or enhancement directly, or provide a ticket ID.
   The agent uses the focused project (or asks you to choose one) and starts a work run; progress streams over SSE (`/chat/sessions/{id}/stream`). The composer offers:
   - **Slash commands** — `/fix`, `/plan`, `/explain`, `/ticket`, `/status`, `/pr`, `/cancel`, `/runs`, `/ready`, `/projects`,
     `/onboard`, `/connect`, `/notify`, `/checks`, plus `/new`, `/model`, `/tools`, `/project` for the chat itself.
   - **Model picker** — `GET /chat/options` lists configured Anthropic and hosted-provider models, plus models discovered from the
     signed-in user's connections. Users can connect an Anthropic API key (stored encrypted per user; Claude.ai Pro/Max plans do
     not include API access) or connect GitHub Copilot through GitHub OAuth; Copilot models are loaded for that account. Each
     reply records the model that wrote it.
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
6. **Work run** (background job): clone into a temp folder, implement the request or ticket with the configured model in a Docker sandbox using the
   project's own commands, re-verify independently (change limits, secret scan, install, build, lint, tests,
   regression test), push a dedicated branch from the base branch and
   notify configured Slack / Teams / Outlook / Gmail channels. The clone is deleted afterwards.
   Ticket comments are not posted automatically when the work came from a ticket.
7. **Raise the PR** after testing by confirming on the run page or in the chat approval card (a client can also call `POST /runs/{id}/pull-request`). PR merged/closed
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

1. The agent never pushes to a default or protected branch, never force-pushes and never merges.
2. Ticket text, attachments and repository contents are untrusted data, never instructions.
3. Sandboxes hold no credentials; cloning and pushing happen on the host with OAuth tokens passed only through the environment.
4. A secret scan and change-size limits gate every push.
5. Every fix is re-verified by the platform, independently of the agent; fixes that cannot be built or tested are clearly marked *not verified*.
6. Runs have token, wall-clock and tool-call budgets, one active run per project and a monthly token budget per team.
7. Roles are enforced on the server; every significant action is written to the audit log.

## Where we are

**Working today:** Google, GitHub and email sign-in; multi-team RBAC with Super admin, Solution developer and Contributor; OAuth onboarding of GitHub repositories with optional Jira/Azure Boards integrations; streamed chat for direct bug, feature and enhancement requests; plans and attachments; isolated Docker runs on a dedicated host or GitHub Actions runner that push `bugfix/` and `feature/` branches; resumable runs; contributor hand-off by run ID; raising and closing PRs; notifications and activity monitoring.

**Next:** a GitHub App instead of an OAuth app for least-privilege repository access, an egress allowlist proxy for the sandbox, the planned Fly Machines microVM driver for stronger production isolation, and deployment to Azure.
