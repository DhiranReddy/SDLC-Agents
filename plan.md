# SDLC Agent — plan to shippable

The product includes sign-in (Google, GitHub, email), GitHub onboarding with a repo picker, chat with model/tool/project pickers and `/` commands, fix runs, team, usage and workspace MCP servers. A real end-to-end fix run and production validation are still required.

Status: `[ ]` not started · `[~]` in progress · `[x]` done · `[!]` blocked

## Phase 1 — must have before launch

### Prove the core flow
- [!] **1. Real end-to-end fix run** — ticket → plan → branch → checks → pull request against a real repo. Blocked on an Anthropic key, a GitHub OAuth app and Docker.
- [ ] **2. GitHub App** — per-repo install permissions, short-lived installation tokens, bot identity. GitHub OAuth sign-in already saves a repository connection; retain that seamless sign-in experience.

### Backend
- [~] **3. Observability** — request IDs, Prometheus `/metrics` (run duration, failure rate, tokens, queue depth), optional OpenTelemetry traces across API → worker → model calls. _(Request IDs and metrics exist; OpenTelemetry exporter is a hook only.)_
- [x] **4. Security hardening** — security headers (CSP, HSTS, frame-ancestors, referrer policy) on API and UI, per-route body limits, strict CORS allowlist in production.
- [x] **5. Data retention** — scheduled cleanup of old run logs, expired email tokens, sessions and `rate_limits` rows; attachments moved out of Postgres into blob storage (local disk / Azure Blob).
- [~] **6. Run guardrails** — per-run caps on tokens, wall time and tool calls; stop starting new work once the org monthly budget is exhausted and let in-flight work finish; one active run per project. _(Checks run between verification steps, but cannot yet interrupt long-running operations.)_
- [~] **7. Worker resilience** — retries with backoff, failed jobs kept in a dead-letter state, recovery of runs left `running` by a crashed worker. _(Queue completion and run status updates are fenced by claim tokens, and workers check their lease before pushing. An already-started remote push cannot be fenced by the database; reconciliation and real crash/push tests remain.)_
- [x] **8. Secrets** — key ring so the encryption key can be rotated without losing data; optional Azure Key Vault source for the key.

### Frontend
- [x] **9. Error, not-found and loading states** — `error.tsx`, `not-found.tsx`, `loading.tsx` per route group, skeleton loaders.
- [x] **10. Session expiry** — a 401 mid-session sends the user to login and returns them to where they were.
- [~] **11. Accessibility** — axe audit, keyboard paths through the composer and its menus, focus management, dark-mode contrast. _(Automated WCAG axe checks pass on sign-in, sign-up, chat and run-detail screens in the fake-provider browser journey; full keyboard, screen-reader, dark-mode and other-page audits remain.)_

### Process
- [~] **12. Tooling** — ESLint + Prettier for both packages, Dependabot, CI runs lint; CI and Docker images validated on a real runner. _(CI workflow and Docker images not yet verified on a real GitHub runner. The Swagger UI update removes the vulnerable static-file dependency; npm audit still reports 6 production dependency vulnerabilities, including 3 high. Review remaining upgrades and compatibility before release.)_
- [~] **13. End-to-end tests** — Playwright: login → onboarding → chat → start run → run detail, using a fake model provider so CI needs no keys. _(The current test skips onboarding and stops before a real branch or PR.)_

## Phase 2 — soon after launch

### Workflow
- [ ] **PR review loop** — the agent reads review comments on its PR and pushes follow-up commits.
- [~] **Re-run with a hint** — retry a failed run from chat or the run page with extra guidance; line-level diff viewer on the run page. _(Run-page retry is available with explicit confirmation; chat retry and the diff viewer remain.)_
- [ ] **Ticket sync back** — comment on the Jira / Azure Boards ticket with the plan, PR link and status; transition its state.
- [ ] **Auto-trigger** — start a run when a ticket gets a label such as `agent-fix`, with an approval step.

### Admin
- [ ] **Enterprise sign-in** — SAML/OIDC SSO, email-domain allowlist, enforced 2FA for password accounts.
- [~] **Fine-grained roles** — viewer / developer / admin per project. _(Per-project roles allowed to start fixes, push prepared fixes and raise PRs are enforced and can only narrow team permissions; viewer roles and broader per-project membership remain.)_
- [~] **Audit log export** — CSV export and a webhook feed. _(Activity views exist; export and webhook delivery remain.)_
- [~] **Notification preferences** — per-user Slack/Teams/email choices and digests. _(In-app inbox and per-event in-app preferences are implemented; channel-specific preferences and digests remain.)_

### Usability
- [~] **Chat** — conversation search, pinned chats, share a chat with a teammate, `@ticket` / `@file` mentions in the composer. _(Search and private pinned chats exist; sharing and mentions remain.)_
- [~] **Live run page** — streamed log with collapsible steps and estimated time left. _(Resumable SSE activity, reconnects, status polling, activity filtering, bounded sandbox stdout/stderr, and live file-operation paths are implemented; collapsible steps and estimated time remain.)_
- [x] **Onboarding checklist** — connect repo → connect tracker → first fix, shown on the chat home.

## Phase 3 — differentiators

- [x] **Repo memory** — editable, curated per-project notes (build quirks and conventions) supplied as bounded reference context to fix runs; automatic learning remains out of scope.
- [ ] **Codebase index** — search/embeddings over the repo so planning is faster and cheaper.
- [~] **Policies** — protected paths, change limits, base branch and per-project start/push/PR role restrictions are configurable and enforced; required reviewers and ticket filters (e.g. priority ≥ P2) remain.
- [ ] **Value dashboard** — time saved, PR merge rate, cost per merged fix.
- [ ] **Model routing** — cheaper model for planning, stronger for fixing, automatic fallback on provider errors.
- [ ] **VS Code extension** — start and watch runs from the editor over the existing MCP endpoint.
- [ ] **Billing** — Stripe plans, seats and usage-based overage on top of the usage tables.

## Order of work

| Phase | Items |
|---|---|
| Next 1–2 weeks | Complete validation and outstanding work in 3–13 |
| Next 2–4 weeks | 1, 2, PR review loop, ticket sync back, SSO |
| After that | Phase 2 remainder, Phase 3 |

External PR and ticket automation should require user approval. Automatic ticket comments have been disabled until an approval-based ticket sync is built. Chat and MCP return a link for explicit PR confirmation on the run page rather than creating one themselves. A run can also push a branch as part of executing the explicitly requested fix.
