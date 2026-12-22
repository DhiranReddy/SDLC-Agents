# SDLC Agent

**Describe a bug or feature in chat. An AI agent makes the change in a locked-down sandbox, runs your project's own build and tests, and pushes a branch for a person to review.**

Jira and Azure Boards are optional: you can start from a plain chat message or import a ticket.

| | |
|---|---|
| **Stack** | TypeScript monorepo: Fastify 5 API and job worker, Next.js 15 web app, PostgreSQL |
| **AI** | Anthropic Claude, Azure OpenAI or NVIDIA-hosted models, switchable per project |
| **Code hosts** | GitHub (OAuth or GitHub App) and Azure Repos |
| **Notifications** | Slack, Microsoft Teams, Outlook and Gmail |
| **Tests** | 462 automated tests across the API and web app, plus Playwright end-to-end tests |

## Status

This is a personal project, still in progress. The full flow has been tested locally with real Git clones, commits and branch pushes, using a stand-in model and a simulated sandbox. **It has not yet completed a full run against a real repository with a real model and Docker.** That is the first item in [plan.md](plan.md).

## How it works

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

1. **Ask.** A user picks a project and describes the change in chat, or gives a ticket ID. For risky changes the agent proposes a plan and waits for approval.
2. **Work in isolation.** A background job clones the repository, creates a `bugfix/` or `feature/` branch, and the agent edits code and adds a regression test inside a sandbox container.
3. **Verify independently.** The platform doesn't trust the agent's word. It checks the size of the change, protected paths and secrets, then reinstalls, builds, lints and tests in a fresh sandbox. Failures go back to the agent.
4. **Push and notify.** If the checks pass and the project allows it, the branch is pushed and the team gets a summary with test steps.
5. **Review.** A Super admin raises the pull request after looking at the diff. The agent never merges.

## Design decisions

- **The agent acts only through tools.** The model never touches a system directly. Every action goes through MCP servers (Model Context Protocol) that check the caller's team and role and write an audit record.
- **Untrusted code never sees a credential.** Repository code runs only in a short-lived Docker container with a read-only root, no capabilities, resource limits and no tokens. Cloning, pushing and every call to GitHub, Jira or the model happen on the host.
- **Roles are enforced on the server.** Contributors can prepare a change but not push it; Solution developers can push branches; only Super admins raise pull requests. The web app only hides what a role can't do.
- **A durable job queue.** Runs and notifications sit in a PostgreSQL queue (`SKIP LOCKED`) with retries, heartbeats, dead letters and crash recovery.

| Capability | Super admin | Solution developer | Contributor |
|---|:---:|:---:|:---:|
| Chat and start work runs | ✅ | ✅ | ✅ (prepared, not pushed) |
| Push feature branches | ✅ | ✅ | ❌ |
| Raise pull requests | ✅ | ❌ | ❌ |
| Onboard projects, manage team and integrations | ✅ | ❌ | ❌ |

## Repository layout

| Folder | What's in it |
|---|---|
| [`sdlc-admin/`](sdlc-admin/README.md) | API, job worker, agents and MCP servers |
| [`sdlc-ui/`](sdlc-ui/README.md) | Web app: sign-in, onboarding, chat, runs, team and activity |
| [`infra/`](infra/README.md) | Docker, deployment and delivery setup |

## Run it locally

Follow [Local setup from scratch](docs/overview.md#local-setup-from-scratch): it covers prerequisites, the database, `config/config.yaml` and the OAuth apps. Then:

```bash
npm install
npm run dev --workspace sdlc-admin   # API on :8000, runs migrations and the job worker
npm run dev --workspace sdlc-ui      # web app on :3000
```

## Read more

- [Full overview](docs/overview.md): every feature, the role model, setup, testing and operations
- [plan.md](plan.md): what's done, what's in progress and what's blocked
