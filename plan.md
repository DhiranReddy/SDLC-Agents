# SDLC Agent — plan to shippable

The product includes sign-in (Google, GitHub, email), repository onboarding, chat with model/tool/project pickers and `/` commands, fix runs, approved PR-feedback follow-ups and ticket updates, release/health evidence, team, usage and workspace MCP servers. A real model/Docker/hosted-SCM end-to-end fix run and production validation are still required.

Status: `[ ]` not started · `[~]` in progress · `[x]` done · `[!]` blocked

## Phase 1 — must have before launch

### Prove the core flow
- [!] **1. Real end-to-end fix run** — request/ticket → plan → branch → checks → pull request against a real repo. Local integration tests now cover successful bug/feature/enhancement branch publication and refusal to publish failed checks, using real temporary Git remotes but a synthetic model and simulated sandbox. The configured provider rejected a bounded synthetic tool-call probe with HTTP 403, and Docker is unavailable. Correct provider authorization, start Docker and validate repository OAuth access before an approved live trial.
- [x] **2. GitHub App** — team installation association with GitHub ownership/admin checks, repository-scoped short-lived installation tokens, bot repository access and admin integration/onboarding UI. OAuth sign-in and existing OAuth projects remain unchanged. Real App registration, installation and live validation require operator-supplied credentials.

### Backend
- [~] **3. Observability** — request IDs, Prometheus `/metrics` (run duration, failure rate, tokens, queue depth), optional OpenTelemetry traces across API → worker → model calls. _(Request IDs and metrics exist; OpenTelemetry exporter is a hook only.)_
- [x] **4. Security hardening** — security headers (CSP, HSTS, frame-ancestors, referrer policy) on API and UI, per-route body limits, strict CORS allowlist in production.
- [x] **5. Data retention** — scheduled cleanup of old run logs, expired email tokens, sessions and `rate_limits` rows; attachments moved out of Postgres into blob storage (local disk / Azure Blob).
- [~] **6. Run guardrails** — per-run caps on tokens, wall time and tool calls; stop starting new work once the org monthly budget is exhausted and let in-flight work finish; one active run per project. _(Model/MCP calls receive the remaining wall deadline; sandbox commands are capped by it. SDK-managed tool calls honor stop tools and limits. Git operations retain separate timeouts, and an in-flight remote push cannot be recalled. Staging/production reject edit-only or commandless verification.)_
- [~] **7. Worker resilience** — retries/backoff, dead letters, durable job attempt history and a tenant-scoped Super admin recovery dashboard. Confirmed reconciliation invalidates expired leases and stops abandoned runs without replay; fix jobs cannot be requeued through the operator retry API. Queue completion/run updates are fenced by claim tokens. An already-started remote push cannot be recalled; real crash/push validation remains.
- [x] **8. Secrets** — key ring so the encryption key can be rotated without losing data; optional Azure Key Vault source for the key.

### Frontend
- [x] **9. Error, not-found and loading states** — `error.tsx`, `not-found.tsx`, `loading.tsx` per route group, skeleton loaders.
- [x] **10. Session expiry** — a 401 mid-session sends the user to login and returns them to where they were.
- [~] **11. Accessibility** — axe audit, keyboard paths through the composer and its menus, focus management, dark-mode contrast. _(Automated WCAG axe checks cover sign-in, sign-up, chat, run detail, administration entry points, lifecycle evidence, Insights, Quality and Monitoring in the fake-provider browser journeys; full keyboard, screen-reader, dark-mode and other-state audits remain.)_

### Process
- [~] **12. Tooling** — ESLint + Prettier for both packages, Dependabot, CI runs lint; CI and Docker images validated on a real runner. _(The six dependency findings are resolved: the production audit reports zero vulnerabilities, and CI now gates moderate-or-higher production findings. CI workflow and Docker images still need validation on a real GitHub runner.)_
- [~] **13. End-to-end tests** — Playwright: login → onboarding → chat → start run → run detail, using a fake model provider so CI needs no keys. _(All four Chromium journeys pass against the production UI bundle and an isolated fake-provider API, including selected-model display, administration, persisted release/linked health evidence, production analytics/quality/monitoring pages and accessibility checks. The workflow journey skips onboarding and stops before a real branch or PR; the worker was disabled during this browser validation.)_

## Phase 2 — soon after launch

### Workflow
- [x] **PR review loop** — GitHub/Azure review feedback starts an explicitly approved follow-up with the original request/model. Separate branches remain the default. Users with push permission can opt into updating the original same-repository PR branch after sandbox verification, live permission/head checks and an ancestry-verified lease-protected push. Long original guidance cannot truncate away the review feedback.
- [x] **Re-run with a hint and reviewable diff** — contextual retries retain model/requirements and require explicit approval; clarification answers are supported. A bounded, redacted, line-numbered diff viewer supports review before publication approval. Snapshots are attempted changes, not live remote diffs; older published runs may lack snapshots.
- [x] **Requirements traceability** — original criteria map to model claims, changed implementation/test references and independent test-command results. Missing/unmet criteria are visible. This advisory checklist does not claim semantic proof or enforce a new publication gate.
- [x] **Ticket sync back** — explicitly confirmed Jira/Azure Boards comments and supported status transitions, with scoped permissions and audit records. No automatic ticket writes.
- [x] **Approval-gated ticket triggers** — project-configured labels on supported Jira/Azure Boards webhooks create durable, deduplicated proposals in an approval inbox. Work starts only after explicit, role-checked approval with refreshed ticket content and normal budget/concurrency restrictions. External webhook setup remains required.
- [~] **Release and operations integration** — manual evidence plus configured GitHub Actions deploy/rollback/health-check requests, explicit Super admin approval, durable dispatch state, correlation-checked status refresh, and uncertain-dispatch recovery without blind retries. Actual operations run through the repository-owned adapter and GitHub environment protections. Azure Pipelines delivery, scheduled monitoring and autonomous rollback remain external.
- [x] **PR readiness evidence** — explicit GitHub refresh for the exact PR head, CI/status checks, current-commit approvals and branch rules. Unknown permissions, incomplete responses, unsupported constraints and moving heads cannot pass. Azure Repos readiness and independent code-owner/last-pusher proof remain unsupported.
- [x] **Quality evidence policies** — bounded operator imports of SHA-scoped SARIF, coverage and dependency/license evidence; disabled-by-default gates and audited, expiring exceptions. Imports require project push permission; evidence is not independently scanner-verified.
- [x] **Monitoring-to-fix proposals** — authenticated generic alert adapter, rotation, deduplication, scoped release correlation and transactionally fenced explicit approval. Native provider adapters, scheduled probes and automatic production actions remain outside this feature.
- [x] **Internal release bundles** — draft Markdown from merged runs, criteria/test evidence, manual deployment checks and rollback guidance; exact-content Super admin publication rechecks provider readiness, source, membership and configured quality gates. No GitHub Release or deployment is created.

### Admin
- [ ] **Enterprise sign-in** — SAML/OIDC SSO, email-domain allowlist, enforced 2FA for password accounts.
- [~] **Fine-grained roles** — viewer / developer / admin per project. _(Per-project roles allowed to start fixes, push prepared fixes and raise PRs are enforced and can only narrow team permissions; viewer roles and broader per-project membership remain.)_
- [~] **Audit log export** — CSV export and a webhook feed. _(Activity views exist; export and webhook delivery remain.)_
- [~] **Notification preferences** — per-user Slack/Teams/email choices and digests. _(In-app inbox and per-event in-app preferences are implemented; channel-specific preferences and digests remain.)_

### Usability
- [~] **Chat** — conversation search, pinned chats, share a chat with a teammate, `@ticket` / `@file` mentions in the composer. _(Search and private pinned chats exist; sharing and mentions remain.)_
- [~] **Live run page** — streamed log with collapsible steps and estimated time left. _(Resumable SSE activity, reconnects, status polling, activity filtering, bounded sandbox stdout/stderr, and live file-operation paths are implemented; collapsible steps and estimated time remain.)_
- [x] **Live Workspace** — unified Activity/Terminal/Files/Diff/Preview/Evidence/Intelligence tabs with real events and recorded command outcomes, never fabricated progress.
- [~] **Private app previews** — explicitly approved, exact-published-commit Docker previews, per-preview subdomains, session-bound private grants, expiry and cleanup. Initial support needs Node-enabled images; active working trees, WebSockets, application sessions and multi-service previews remain.
- [~] **Visual verification** — actual isolated Playwright desktop/mobile HTTP, console, overflow and axe checks with separately consented screenshots. Arbitrary business-flow automation and the real Docker trial remain outstanding.
- [x] **Execution replay/evidence** — bounded chronological replay/export, source/check/diff provenance and authenticated, size-limited, expiring artifacts. Screenshot contents cannot be guaranteed secret-redacted.
- [x] **Onboarding checklist** — connect repo → connect tracker → first fix, shown on the chat home.

## Phase 3 — differentiators

- [x] **Repo memory** — editable, curated per-project notes (build quirks and conventions) supplied as bounded reference context to fix runs; automatic learning remains out of scope.
- [~] **Codebase index** — bounded commit-aware lexical search and advisory component/test suggestions, supplied to planning and the run UI. Embeddings, semantic call graphs and complete dependency-impact analysis are not implemented.
- [~] **Policies** — protected paths, change limits, base branch and per-project start/push/PR role restrictions are configurable and enforced; required reviewers and ticket filters (e.g. priority ≥ P2) remain.
- [~] **Value dashboard** — project Insights includes merge rate, observed workflow frequency/failure, reported recovery and per-model estimated spend per merged outcome. Definitions distinguish request-to-observed-merge from DORA lead time; missing prices/timestamps remain unavailable. Time-saved and independently measured production outcomes are not invented.
- [ ] **Model routing** — cheaper model for planning, stronger for fixing, automatic fallback on provider errors.
- [ ] **VS Code extension** — start and watch runs from the editor over the existing MCP endpoint.
- [ ] **Billing** — Stripe plans, seats and usage-based overage on top of the usage tables.

## Order of work

| Phase | Items |
|---|---|
| Next 1–2 weeks | Complete validation and outstanding work in 3–13 |
| Next 2–4 weeks | 1, 2, PR review loop, ticket sync back, SSO |
| After that | Phase 2 remainder, Phase 3 |

External PR and ticket automation require user approval. Ticket sync now requires explicit confirmation, as does starting a review-feedback follow-up. Chat and MCP return a link for explicit PR confirmation on the run page rather than creating one themselves. A run can also push a branch as part of executing the explicitly requested fix. Use the read-only `doctor` command to diagnose database, Docker and model readiness before starting a live run; an optional model probe sends only a bounded synthetic tool request.
