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
apps/api/            Fastify REST + SSE API, SQL migrations, workflow nodes
apps/web/            Next.js dashboard
packages/sandbox/    SandboxDriver interface and Docker / Fly implementations
infra/               Deployment notes and manifests
```

## Quickstart

Requires Node.js 22+, npm, and Docker.

```bash
make setup      # create .env if needed and install workspace dependencies
make up         # start postgres, redis, minio
make migrate    # apply SQL schema
make seed       # create demo org, users, project, and approval-ready run
make api        # http://localhost:8000
make web        # http://localhost:3000
```

The existing dashboard uses the API at `http://localhost:8000` and the development user
`dev@example.com`. Change `NEXT_PUBLIC_API_URL` or `NEXT_PUBLIC_DEV_USER` to override these
defaults.

## API

- `GET /health` checks PostgreSQL and Redis.
- `/projects` supports listing, creating, reading, and updating projects.
- `/runs` supports listing, creating, reading, approving/rejecting, cancelling, replaying
  progress events, and streaming progress over SSE.
- `/github` handles GitHub App installation callbacks, repository listing, and signed webhooks.

The development authentication stub trusts `X-Dev-User` only when `ENVIRONMENT=development`.
It is refused in staging and production until real authentication is implemented.

## GitHub App setup

Create a GitHub App with a callback URL of `http://localhost:8000/github/callback`, a webhook
URL ending in `/github/webhook`, repository Contents and Pull requests read/write permissions,
Metadata read permission, and the Installation event subscription. Put the App ID, slug, private
key, and webhook secret in `.env`.

Installation tokens are kept on the API host. They are never passed into a sandbox. Cloning and
pushing stay on the host; only repository verification runs inside the isolated sandbox.

## Safety invariants

1. The agent never pushes to a default/protected branch and never force-pushes.
2. Repository contents and ticket text are untrusted data, never instructions.
3. Sandbox egress is disabled unless explicitly enabled through an allowlist.
4. A secret scan gates every push.
5. Approval records the SHA-256 of the precise analysis payload reviewed.
6. Runs have declared token, wall-clock, and repository-size budgets.
