<p align="center">
  <img src="sdlc-ui/src/app/icon.svg" width="72" alt="SDLC Agent logo">
</p>

<h1 align="center">SDLC Agent</h1>

<p align="center">
  <b>Describe a bug or feature in chat. An AI agent makes the change in a locked-down sandbox, runs your project's own build and tests, and pushes a branch for a person to review.</b>
</p>

<p align="center">
  <a href="#run-it-locally"><b>Run it locally</b></a> ·
  <a href="#product-tour">Product tour</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/overview.md">Full overview</a> ·
  <a href="plan.md">Plan</a>
</p>

<p align="center">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white">
  <img alt="Fastify" src="https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white">
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-tools-555">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-sandbox-2496ED?logo=docker&logoColor=white">
  <img alt="Tests" src="https://img.shields.io/badge/tests-462_+_Playwright-0a5c36">
</p>

<p align="center">
  <img src="docs/media/journey.gif" width="900" alt="Signing in, chatting with the agent, starting a fix run and opening it">
  <br><sub>The end-to-end test journey: sign in, chat with the agent, start a fix run and open it.</sub>
</p>

---

## What SDLC Agent is

Software changes often start as a bug report or feature idea in chat, not a ticket. Someone still has to understand the request, find the code, make a focused change, run the checks and push it for review. SDLC Agent does that path with an AI agent and keeps people in control: the agent works on its own branch, the platform re-checks everything the agent claims, and a person raises the pull request. It never merges.

Jira and Azure Boards are optional: start from a plain chat message or import a ticket.

> Designed, built and tested by **Dhiran Reddy**, with contributions from **ReddyUgesh-Fullstack**.

## Status

This is a personal project, still in progress. The full flow has been tested locally with real Git clones, commits and branch pushes, using a stand-in model and a simulated sandbox. **It has not yet completed a full run against a real repository with a real model and Docker.** That is the first item in [plan.md](plan.md).

## Product tour

Every recording below is a real run of the end-to-end test suite: the real API, web app and PostgreSQL database, with a stand-in model that echoes its input instead of calling Claude.

### Ask, and the agent works on a branch

The journey above signs in, chats with the agent, starts a fix run and opens its run page, which streams the run's activity as it happens.

### Approvals, recovery and teams

<img src="docs/media/approvals-recovery-team.gif" width="900" alt="Personal approvals, worker recovery, and creating and administering a new team">

Proposals from ticket updates wait in an approvals inbox. Super admins can inspect stuck jobs on the recovery page, and create and manage teams and roles.

### Releases and operational evidence

<img src="docs/media/release-evidence.gif" width="900" alt="Recording a release and operational health on a project's lifecycle page">

Each project has a lifecycle page that records releases, deployment outcomes and operational health, and links them to each other.

### Insights, quality and monitoring

<img src="docs/media/insights-quality-monitoring.gif" width="900" alt="Project insights, quality evidence and monitoring proposals">

Per-project pages for delivery insights, imported quality evidence (SARIF, coverage, dependency reports) and monitoring alerts that become fix proposals only after someone approves them.

---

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
