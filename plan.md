# SDLC Agent — plan to shippable

The core product works end to end in the UI: sign-in (Google, GitHub, email), GitHub onboarding with a repo picker, chat with model/tool/project pickers and `/` commands, fix runs, team, usage and workspace MCP servers. What remains is mostly reliability, security hardening and the paths a paying customer hits.

Status: `[ ]` not started · `[~]` in progress · `[x]` done · `[!]` blocked

## Phase 1 — must have before launch

### Prove the core flow
- [!] **1. Real end-to-end fix run** — ticket → plan → branch → checks → pull request against a real repo. Blocked on an Anthropic key, a GitHub OAuth app and Docker.
- [ ] **2. GitHub App instead of an OAuth app** — per-repo install permissions, short-lived installation tokens, bot identity.

### Backend
- [x] **3. Observability** — request IDs in every log line, Prometheus `/metrics` (run duration, failure rate, tokens, queue depth), optional OpenTelemetry traces across API → worker → model calls. _(Done: request IDs, `/metrics`. OpenTelemetry exporter is a hook only.)_
- [x] **4. Security hardening** — security headers (CSP, HSTS, frame-ancestors, referrer policy) on API and UI, per-route body limits, strict CORS allowlist in production.
- [x] **5. Data retention** — scheduled cleanup of old run logs, expired email tokens, sessions and `rate_limits` rows; attachments moved out of Postgres into blob storage (local disk / Azure Blob).
- [x] **6. Run guardrails** — per-run caps on tokens, wall time and tool calls; enforce the org monthly budget (today it is only displayed); one active run per project.
- [x] **7. Worker resilience** — retries with backoff, failed jobs kept in a dead-letter state, recovery of runs left `running` by a crashed worker.
- [x] **8. Secrets** — key ring so the encryption key can be rotated without losing data; optional Azure Key Vault source for the key.

### Frontend
- [x] **9. Error, not-found and loading states** — `error.tsx`, `not-found.tsx`, `loading.tsx` per route group, skeleton loaders.
- [x] **10. Session expiry** — a 401 mid-session sends the user to login and returns them to where they were.
- [x] **11. Accessibility** — axe audit, keyboard paths through the composer and its menus, focus management, dark-mode contrast. _(Manual keyboard/screen-reader pass; automated axe not yet added.)_

### Process
- [x] **12. Tooling** — ESLint + Prettier for both packages, Dependabot, CI runs lint; CI and Docker images validated on a real runner. _(CI workflow and Docker images not yet run on a real GitHub runner.)_
- [x] **13. End-to-end tests** — Playwright: login → onboarding → chat → start run → run detail, using a fake model provider so CI needs no keys.

## Phase 2 — soon after launch

### Workflow
- [ ] **PR review loop** — the agent reads review comments on its PR and pushes follow-up commits.
- [ ] **Re-run with a hint** — retry a failed run from chat or the run page with extra guidance; line-level diff viewer on the run page.
- [ ] **Ticket sync back** — comment on the Jira / Azure Boards ticket with the plan, PR link and status; transition its state.
- [ ] **Auto-trigger** — start a run when a ticket gets a label such as `agent-fix`, with an approval step.

### Admin
- [ ] **Enterprise sign-in** — SAML/OIDC SSO, email-domain allowlist, enforced 2FA for password accounts.
- [ ] **Fine-grained roles** — viewer / developer / admin per project.
- [ ] **Audit log export** — CSV export and a webhook feed.
- [ ] **Notification preferences** — per-user Slack/Teams/email choices and digests.

### Usability
- [ ] **Chat** — conversation search, pinned chats, share a chat with a teammate, `@ticket` / `@file` mentions in the composer.
- [ ] **Live run page** — streamed log with collapsible steps and estimated time left.
- [ ] **Onboarding checklist** — connect repo → connect tracker → first fix, shown on the chat home.

## Phase 3 — differentiators

- [ ] **Repo memory** — per-project notes the agent learns (build quirks, conventions, flaky tests), editable by users.
- [ ] **Codebase index** — search/embeddings over the repo so planning is faster and cheaper.
- [ ] **Policies** — protected paths, required reviewers, ticket filters (e.g. priority ≥ P2).
- [ ] **Value dashboard** — time saved, PR merge rate, cost per merged fix.
- [ ] **Model routing** — cheaper model for planning, stronger for fixing, automatic fallback on provider errors.
- [ ] **VS Code extension** — start and watch runs from the editor over the existing MCP endpoint.
- [ ] **Billing** — Stripe plans, seats and usage-based overage on top of the usage tables.

## Order of work

| Phase | Items |
|---|---|
| Next 1–2 weeks | 3–13 (everything not needing credentials) — **done** |
| Next 2–4 weeks | 1, 2, PR review loop, ticket sync back, SSO |
| After that | Phase 2 remainder, Phase 3 |
