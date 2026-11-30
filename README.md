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
| Dashboard | Next.js (App Router) |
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

### Database migrations

Migrations run automatically when the API starts. Create the database (for example in
pgAdmin), fill in the `database` section of `config/config.yaml`, and start the API. Every pending
`sdlc-admin/migrations/NNNN_name.sql` file is applied once, in filename order, and recorded in
`schema_migrations`. To change the schema, add a new numbered file — never edit an applied one.

The schema (`sdlc-admin/migrations/0001_initial.sql`) covers identity (`orgs`, `users`,
`auth_sessions`, `oauth_states`, `oauth_connections`), projects (`projects`, `repositories`,
`ticket_integrations`), work (`tickets`, `chat_sessions`, `chat_messages`, `agent_runs`,
`run_events`, `jobs`), notifications (`notification_channels`, `notifications`, `webhook_events`)
and `audit_log`.

## User flow

1. **Sign in with Google** (`GET /auth/google/login`). Sign-up is automatic; users of the same Google
   Workspace domain share an organisation. Sessions use a 15-minute JWT access token plus a rotating
   httpOnly refresh cookie (7 days idle, 30 days maximum); reusing an old refresh token revokes the session.
2. **Connect accounts with OAuth** (`GET /connections/{github|azure_devops|atlassian}/authorize`). Tokens
   are stored AES-256-GCM encrypted and refreshed automatically. No personal access tokens.
3. **Onboard a project** (`POST /user-project-onboarding`): repository, branches and base branch (e.g. `dev`).
   The language and build/test toolchain are detected automatically (Python, TypeScript/JavaScript, React,
   Angular, Java Maven/Gradle, .NET, PHP, C/C++ CMake/Make, Go, Rust, Ruby, static HTML/CSS) and can be overridden.
4. **Connect Jira or Azure Boards** (`POST /project-ticket-integration`).
5. **Chat** (`/chat/sessions`): the agent greets the user, reads a ticket ("7325"), asks which project,
   then starts a fix. Progress streams over SSE (`/chat/sessions/{id}/stream`).
6. **Fix run** (background job): clone into a temp folder, fix with Claude in a Docker sandbox using the
   project's own commands, re-verify independently (change limits, secret scan, install, build, lint, tests,
   regression test), push `ai-fix/<ticket>-<summary>` from the base branch, comment on the ticket and
   notify Slack / Teams / Outlook / Gmail. The clone is deleted afterwards.
7. **Raise the PR** after testing ("raise PR" in chat, or `POST /runs/{id}/pull-request`). PR merged/closed
   events arrive through `/webhooks/github` and `/webhooks/azure-devops`.

Swagger is served at `http://localhost:8000/docs` outside production. In development,
`POST /auth/dev-login` returns an access token without Google; click **Authorize** and paste it.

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
