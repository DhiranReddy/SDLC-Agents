# SDLC Agent

*AI bug-fixing agent: from ticket to a pull request*

Team overview · December 2026

## What is SDLC Agent?

Once a project is past development and into QA or production, every defect follows the same manual path: a ticket is raised in Jira or Azure Boards, a developer reads it, finds the relevant code, reproduces the issue, makes the change, tests it and pushes it for review. A large share of that effort is repetitive, especially for clearly described defects with defined acceptance criteria.

SDLC Agent is a secure, multi-team web application that automates that path with an AI agent and keeps developers in control. After signing in with their organisation account, a user onboards a project, connects it to the team's ticket system and source repository, and from then on works with the agent through a chat console.

In one line: **ticket number in chat → AI reads the ticket and acceptance criteria → fixes the code in an isolated sandbox → verifies with the project's own build and tests → pushes a feature branch → the team is notified with a summary and test steps → a Super admin raises the pull request.**

## How it's built

The design follows one rule: **the agent only acts through tools.** The AI model (Anthropic Claude, Azure OpenAI or any OpenAI-compatible model such as NVIDIA) never touches a system directly; it calls tools on **MCP servers** (Model Context Protocol, the open standard AI assistants use to call external tools). Every action therefore goes through a controlled, role-checked and audited surface.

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
  CA & FA -->|LLM calls| LLM[Claude · Azure OpenAI · NVIDIA]
```

*Numbered arrows match the flow below.*

## The pieces

| Component | Kind | What it does |
|---|---|---|
| **Web app** (`sdlc-ui`) | Next.js app | Sign-in (Google, GitHub, email), onboarding wizard, chat console with streamed replies, runs dashboard, team and role management, activity monitoring. |
| **API** (`sdlc-admin`) | Fastify REST + SSE | Auth and sessions, OAuth connections, projects, chat, runs, teams/RBAC, notifications, webhooks, usage, metrics. Applies database migrations on startup. |
| **Chat agent** | AI agent | Greets the user, reads tickets, confirms the project, proposes a plan when the change is risky, starts fixes, pushes prepared fixes and raises or closes PRs — only through the **sdlc-platform** MCP server. |
| **sdlc-platform MCP** | MCP server (in-process, also at `POST /mcp`) | 19 tools for accounts, projects, tickets, fix runs, pull requests and notifications. Enforces the caller's team and role inside every tool. |
| **Fix agent** | AI agent (background job) | Works one ticket in a cloned repository through four per-run MCP servers: **ticket**, **workspace**, **sandbox**, **fix-control** (14 tools). |
| **Job worker** | Postgres queue (`SKIP LOCKED`) | Runs fix runs and notification deliveries with retries, heartbeats, dead letters and crash recovery. Runs inside the API process by default, or standalone. |
| **Sandbox** | Docker container per run | Read-only root, no capabilities, CPU/memory/PID limits, no credentials. Runs the project's own install/build/lint/test commands. Falls back to an edit-only mode when Docker is not available. |
| **Notifications** | Senders | Slack and Teams webhooks, Outlook (Microsoft Graph) and Gmail (Gmail API). The person who started a fix is emailed at every stage. |

## The flow, step by step

1. **Sign in and choose a team —** Users sign in with Google, GitHub or email and password. A user can belong to several **teams** and switches between them; their role applies per team.
2. **Onboard (Super admin) —** Connect GitHub or Azure DevOps with OAuth, tick the repositories to onboard and their base branch, and connect Jira or Azure Boards. The language and build/test toolchain are detected automatically.
3. **Ask the agent —** In chat the user gives a ticket number (`SCRUM-2`, `7325`). The agent fetches the ticket, summarises it with its acceptance criteria, and asks which project to fix it in. For risky changes it proposes a plan and waits for approval.
4. **Fix in isolation —** A background run clones the repository into a temporary folder, creates `bugfix/<ticket>` (bugs) or `feature/<ticket>` (other types), and the fix agent finds the root cause, edits the code and adds a regression test, running the project's own commands in the sandbox.
5. **Verify independently —** The platform re-checks the change itself, never trusting the agent: change-size limits, protected paths, a secret scan, and a fresh-sandbox install, build, lint and test, plus a regression-test check. Failures go back to the agent for another attempt.
6. **Push and notify —** If every check passes the change is committed (`SCRUM-2: Add Google SSO login button`) and pushed to the feature branch. The team gets a summary with clear test steps in chat, by email and on any configured channel.
7. **Review and PR —** The developer tests the branch. When asked to *raise PR*, the agent links to the run page, where a **Super admin** confirms and the pull request into the base branch is created. Ticket comments are not posted automatically. Merges and closes come back through webhooks.

**Contributors** can prepare fixes but not push them: their run stops at **prepared** (checked and saved). They share the run ID, and a Solution developer or Super admin says *push run &lt;id&gt;* — the saved change is re-applied and pushed without running the AI again.

## Roles

| Capability | Super admin | Solution developer | Contributor |
|---|:---:|:---:|:---:|
| Chat, read tickets, start fixes | ✅ | ✅ | ✅ (fix is prepared, not pushed) |
| Push feature branches (incl. a contributor's prepared fix by run ID) | ✅ | ✅ | ❌ |
| Raise pull requests; close PRs raised by SDLC Agent | ✅ | ❌ | ❌ |
| Create, rename, delete teams; invite, re-role, remove members | ✅ | ❌ | ❌ |
| Onboard projects, connect ticket systems, notification channels, MCP servers, budget | ✅ | ❌ | ❌ |
| Activity: sessions, prompts, actions, team health | ✅ | ❌ | ❌ |

Roles are enforced on the server (REST routes and inside every MCP tool); the UI only hides what a role cannot do.

## Local setup from scratch

### Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| **Node.js** + npm | 22 or newer | Both applications |
| **PostgreSQL** | 15 or newer (local service or Docker) | All data |
| **Git** | 2.40+ | Cloning and pushing in fix runs |
| **Docker Desktop** or **Rancher Desktop** (dockerd) | any recent | The fix sandbox. Optional: without it fixes run in edit-only mode and are marked *not verified* |
| An **AI model key** | Anthropic, Azure OpenAI, or an OpenAI-compatible API (e.g. NVIDIA `nvapi-…`) | Chat replies and fix runs |
| **OAuth apps** | Google, GitHub, Atlassian (and/or Azure DevOps) | Sign-in, repositories, tickets |

### 1. Clone and install

```powershell
git clone https://github.com/DhiranReddy/SDLC-Agent.git
cd SDLC-Agent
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

anthropic: { api_key: <key> }          # or azure_openai / openai_compatible, see sdlc-admin/README.md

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

### 6. First fix, end to end

1. Sign in → **Onboarding**: connect GitHub, tick a repository, choose its base branch, connect Jira and pick the project key.
2. Create a Jira ticket with a clear description and acceptance criteria (e.g. `SCRUM-2`).
3. In **Chat**: `show ticket SCRUM-2`, then `fix SCRUM-2`. Follow the live progress.
4. Check the pushed `bugfix/SCRUM-2` or `feature/SCRUM-2` branch, test it, then (as Super admin) say `raise PR` and confirm on the run page.

## Everyday commands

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
config/              config.yaml with all backend secrets (git-ignored)
sdlc-admin/          Backend: API, worker, agents, MCP servers, sandbox, migrations, tests
sdlc-ui/             Frontend: Next.js app, API client, Vitest and Playwright tests
infra/               Deployment notes
.github/             CI workflow and Dependabot
docker-compose.yml   Local Postgres, Redis, MinIO and optional app containers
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

**Working today:** Google, GitHub and email sign-in; multi-team RBAC with Super admin, Solution developer and Contributor; OAuth onboarding of GitHub repositories and Jira projects; streamed chat with plans and attachments; fix runs that push `bugfix/` and `feature/` branches with short commit messages; resumable runs (a failed push reuses the saved fix without another AI call); contributor hand-off by run ID; raising and closing PRs; email notifications at every stage; activity monitoring of sessions, prompts and actions.

**Next:** a GitHub App instead of an OAuth app for least-privilege repository access, an egress allowlist proxy for the sandbox, the Fly Machines sandbox driver for production isolation, and deployment to Azure.
