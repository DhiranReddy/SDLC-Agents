# SDLC Agent — Web app (`sdlc-ui`)

_The chat console and team workspace for SDLC Agent_

Team overview · December 2026

## What is `sdlc-ui`?

`sdlc-ui` is the browser application people use every day: sign in, pick a team, onboard repositories, talk to the agent in a chat console, follow fix runs live, manage the team's roles, and (for Super admins) monitor activity. It holds no secrets and no business rules of its own — every action is a call to the `sdlc-admin` API, which enforces roles on the server. The UI only shows or hides what the signed-in user's role allows.

In one line: **sign in → choose team → onboard a repo → describe a bug, feature or enhancement (or optionally provide a ticket) → watch the run → test the branch → raise the PR.**

## How it's built

| Concern    | Choice                                                                                                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework  | **Next.js 15** (App Router, client components), **React 19**, TypeScript                                                                                                                                                                          |
| Styling    | **Tailwind CSS v4** + **shadcn/ui** components (`src/components/ui`), `lucide-react` icons, Geist fonts, light/dark theme                                                                                                                         |
| API access | `src/lib/api.ts` — typed client with bearer access token, automatic refresh via the httpOnly refresh cookie, session-expiry handling; feature clients in `team-api.ts`, `activity-api.ts`, `account-api.ts`, `usage-api.ts`, `mcp-servers-api.ts` |
| Streaming  | Fetch-based Server-Sent Events for chat replies and live run progress (SSE needs the `Authorization` header, so `EventSource` is not used)                                                                                                        |
| Roles      | `GET /auth/me` returns `role`, `role_label`, `permissions` and `teams`; `src/lib/roles.ts` holds the labels and descriptions                                                                                                                      |
| Security   | Strict Content-Security-Policy and security headers from `next.config.mjs`; `connect-src` limited to the API origin                                                                                                                               |
| Tests      | **Vitest** + Testing Library for units, **Playwright** for end-to-end                                                                                                                                                                             |

## Production error reporting

The root layout mounts browser `error` / `unhandledrejection` listeners; route and
root error boundaries also report and display a stable support reference.
`ApiError` preserves `status` and adds optional `requestId` / `code`; its message
includes a validated support reference when present, so existing toast and inline
error handlers show it automatically. API error envelopes prefer `request_id`
from the body, falling back to the exposed `x-request-id` header. Legacy errors
without a reference keep their original message.

`src/lib/client-errors.ts` sends only authenticated, best-effort
`POST /client-errors` requests with bearer auth, omitted cookies, no redirects,
no refresh/retries and a five-second timeout. Arbitrary error messages and rejected
objects are **not transmitted**: only an allowlisted error category, optional
Next.js built-asset stack locations, a pathname with dynamic/unknown segments
redacted (never query/hash), a generated UUID and validated API correlation fields
are sent. No prompts, payloads, user/team fields, tokens or cookies go in the body.
Aborts/stale-context work and normal HTTP401 errors are ignored. Reports are
deduplicated across browser/boundary events for one minute and capped at five
attempts per minute per tab, including failures; there is no persistent queue.
Failures produce only a fixed sanitized warning and never prevent recovery.

The API must accept the documented client-error schema and return
`202 { error_id, request_id }`, deriving identity/team/release and re-sanitizing
and rate-limiting server-side. CORS must expose `x-request-id`. The UUID remains
visible when delivery fails or the user is signed out; it does not prove that a
server record exists. Reporting is intentionally conservative: private error
details and non-built-asset frames are unavailable to production diagnostics.

## Pages

| Route                                                  | Who                                 | What it does                                                                                                                                                                                                               |
| ------------------------------------------------------ | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/login`                                               | Public                              | Sign in or sign up with Google, GitHub or email + password; providers that are not configured are shown as such                                                                                                            |
| `/auth/callback`                                       | Public                              | Finishes OAuth sign-in and opens chat (new users go to onboarding)                                                                                                                                                         |
| `/verify-email`, `/forgot-password`, `/reset-password` | Public                              | Email verification and password reset                                                                                                                                                                                      |
| `/invite?token=…`                                      | Public / user                       | Accept a team invitation; the team is added to your teams and becomes current                                                                                                                                              |
| `/onboarding`                                          | Super admin                         | Wizard: connect GitHub or Azure DevOps → tick repositories (search, multi-select, base branch per repo) → optionally connect Jira / Azure Boards → invite members. Other roles see "Ask a Super admin to onboard projects" |
| `/chat`                                                | Member                              | Chat console: streamed replies, tool steps, plan cards, slash commands, model and tool pickers, project focus, attachments, live run progress                                                                              |
| `/runs`, `/runs/[id]`                                  | Member                              | Run dashboard with status filters (incl. _Prepared (waiting for push)_); run detail with timeline, changes, checks, test steps, PR review feedback and approved follow-up/ticket sync                                      |
| `/approvals`                                           | Member (approval: current project/run roles) | Deduplicated ticket-triggered proposals, explicit approval/rejection and stale-content feedback |
| `/recovery`                                            | Super admin                         | Queue diagnostics, retained job attempts and confirmed stopping of abandoned work; never replays fix jobs |
| `/projects`                                            | Member                              | Onboarded projects and project lifecycle evidence                                                                                                                                                                          |
| `/projects/[id]/lifecycle`                             | Member (record: project push roles) | Manual release/health evidence plus approval-gated GitHub Actions deploy, rollback and health-check requests; dispatch requires Super admin approval                                                                        |
| `/projects/[id]/quality` | Member (import: project push roles; policy/exceptions: Super admin) | SHA-scoped SARIF, coverage and dependency/license evidence with disabled-by-default policies and expiring exceptions |
| `/projects/[id]/monitoring` | Member (configure: Super admin; decisions: project start roles) | Secret-protected generic alert ingestion and explicitly approved, deduplicated fix proposals |
| `/projects/[id]/insights` | Member (draft: project push roles; publish/analytics: Super admin) | Internal release bundles, Markdown export and delivery/model-cost analytics with explicit data limitations |
| `/integrations`                                        | Member (manage: Super admin)        | Connected accounts and notification cards: Slack OAuth/webhooks, Teams Workflows, Telegram private-chat pairing, Outlook/Gmail recipients; event/scope preferences, tests and disconnect                                         |
| `/team`                                                | Member (manage: Super admin)        | Your joined teams, incoming invitations with Accept / Decline, members and roles, outgoing invites, rename, audit log, danger zone (delete team) |
| `/activity`                                            | Super admin                         | Team health and monitoring: KPIs, failures, per-member table, sessions, prompts, actions                                                                                                                                   |
| `/usage`                                               | Member (budget: Super admin)        | Token usage, cost estimate, monthly budget                                                                                                                                                                                 |
| `/workspace`                                           | Member (manage: Super admin)        | External MCP servers for the chat agent                                                                                                                                                                                    |
| `/settings`                                            | User                                | Profile, password, sign-in methods, sessions                                                                                                                                                                               |

## What each role sees

Notification setup does not require a separate name. Slack opens authorization in a new tab when the host Slack app is configured; Telegram opens private-chat bot pairing and still requires explicit confirmation back in the browser. Blocked tabs have a reusable continuation link. Teams offers an Open Microsoft Teams button and guided Workflows setup, followed by pasting the generated HTTP POST URL. Slack also retains a guided manual webhook fallback.

Quick connections default to all projects and events, stated on the cards. Optional preferences let manual connections narrow that scope, and Manage can change any connection's scope, events and optional display label afterward. A display label only names the destination in SDLC Agent; it does not rename a provider workspace, channel or chat.

| UI element                                                                         | Super admin | Solution developer |        Contributor        |
| ---------------------------------------------------------------------------------- | :---------: | :----------------: | :-----------------------: |
| Team switcher (switch between own teams)                                           |     ✅      |         ✅         |            ✅             |
| Your teams and incoming invitation Accept / Decline on the Team page              |     ✅      |         ✅         |            ✅             |
| "Create team" on the Team page / "New workspace" in the switcher                    |     ✅      |         ✅         |            ✅             |
| Team page: invite, change role, deactivate, remove, rename, delete                 |     ✅      |     read-only      |         read-only         |
| Onboarding wizard, "Onboard projects…" in the projects dropdown                    |     ✅      |         —          |             —             |
| Start work runs from chat                                                          |     ✅      |         ✅         | ✅ (changes are prepared) |
| Run detail: **Push feature branch** (prepared runs)                                |     ✅      |         ✅         |     share run ID box      |
| Run detail: **Raise pull request**                                                 |     ✅      | disabled, tooltip  |     disabled, tooltip     |
| Run detail: **Close pull request** (confirm dialog; PRs raised by SDLC Agent only) |     ✅      |         —          |             —             |
| Activity page in the sidebar                                                       |     ✅      |         —          |             —             |
| Manage notification channels, MCP servers, budget                                  |     ✅      |         —          |             —             |

## The flow in the UI

1. **Sign in** at `/login`. Your private workspace displays **Admin user**. The Workspaces dropdown lists your personal workspace and memberships with their independent roles. Every account can create a team, including Contributors and Developers in other teams. The final setup screen shows the team name, locked creator email/Superadmin role, and a member email/role row together. Use **Add another member** for more people; empty rows are optional. These rows create pending invitations, not automatic membership.
2. **Onboard**: only newly created accounts are automatically sent to `/onboarding` through repository OAuth/selection, optional Jira OAuth, and team creation or personal-only completion. Returning sign-ins open chat (or the requested page), even when setup is unfinished. Setup remains available explicitly from Projects; the workspace switcher lists memberships, invitations and **New workspace**, not duplicate project/navigation links. After Atlassian OAuth, choose an accessible Jira project from the dropdown and click **Link and continue**; the Jira site and project key are supplied automatically. A single accessible project is preselected. Loading failures can be retried, and empty listings explain how to check access or reconnect. Repository and ticket steps have skips; unfinished setup can be resumed later. Shared-team project onboarding still requires that team's Superadmin. Personal projects and conversations are not automatically exposed to a new team.
3. **Chat**: describe a bug, feature or enhancement and choose a project; no ticket is required. The agent may show a plan card for approval before starting work. If you provide a ticket ID, the agent can import its details and acceptance criteria. Progress streams into the conversation.
4. **Run**: `/runs/[id]` shows each step live: cloning, fixing (every tool call, with the reason when one fails), verification checks, push. Edit-only runs are labelled _not verified_. Failed/cancelled runs offer a confirmed retry retaining the original model and requirements. Awaiting-input runs show **Answer and retry** with the clarification question. The editable dialog includes prior guidance, warns that a separate branch may be pushed and never carries over approval to update an existing PR. The full timeline is refreshed when polling or SSE reports completion.
5. **Hand-off**: Superadmin and Solution developer runs automatically push ticket-named branches when checks and project push policy allow, then wait at _Ready for test_ for PR review and confirmation. Contributors' runs end as _Prepared_ and share the run ID with a Developer/Superadmin. Those reviewers inspect the saved diff/checks, approve that exact revision and push without rerunning the AI. Project push restrictions can also leave other roles' runs prepared. Requesting changes requires a comment; **Revise changes** starts a confirmed new run.
   In chat, requesting a prepared push instead offers **Review and push**: inspect the saved checks, **Load diff**, then **Confirm approval and push**. This records approval and queues that exact saved revision together, without rerunning the AI or creating a PR. Contributors/read-only viewers cannot confirm. Stale revisions, unavailable/truncated/binary diffs and publishing errors are shown explicitly; validation or queueing failures do not register an approval.
6. **PR**: every successful new-branch completion automatically shows the pushed branch and PR choices in chat. Superadmins can click **Create PR** to open the provider's prefilled form in a new tab and submit manually, or **Create PR for me** to inspect the published checks/diff and **Confirm and raise PR**. Chat confirmation records exact-revision approval and creates the PR together, retaining server-side role/project/revision/remote-head checks; merely asking for choices creates nothing. Developers stop at the feature branch and hand PR creation to a Superadmin. The existing run-page review-then-raise workflow also remains available. Run-page links render as **View fix run** buttons. Personal-only work does not require shared-team approval. **Close pull request** abandons it without merging.
7. **Review and operations**: run detail can read current PR feedback; a member must explicitly confirm before a follow-up starts. Users with push permission may opt into verified updates to the existing PR branch; otherwise a separate branch is created. Ticket comments/status changes require separate confirmation. Project lifecycle pages retain manual evidence and add GitHub Actions delivery configuration, pending deploy/rollback/health-check requests, explicit Super admin dispatch approval and correlated status refresh. The repository-owned workflow executes the operation; see the [delivery setup](../infra/README.md#delivery-and-operations).

Run detail also provides **Load diff**: expandable file patches with old/new line numbers, explicit truncation warnings and omitted binary contents. This is a bounded snapshot, not the current remote branch. The **Requirements checklist** retains omitted original criteria and distinguishes unaddressed work, agent claims, explicitly unmet work and recorded file/test evidence. Evidence is advisory, never a claim of per-criterion semantic proof.

Super admins configure a ticket trigger label in project settings. Authenticated tracker events create proposals in **Approvals**; starting work still requires confirmation and refreshed ticket content. **Recovery** shows failure reasons, queue/live-lease blockers and retained history. Stopping abandoned work does not undo a push; open the run for an explicitly approved separate retry.

**Integrations** includes GitHub App installation association for Super admins. App-backed onboarding uses installation access; OAuth sign-in and existing OAuth-backed repositories continue working. The App must be registered/configured on the backend and installed in GitHub first; no private key is requested in the browser.

Runs with PRs expose **Refresh PR readiness**. GitHub checks, reviews and branch rules are read for the exact head; unknown permissions, stale/incomplete evidence and unsupported policy checks never become green. The display is a dated snapshot, not authority to merge.

Chat and run details show a compact **Live code changes** panel as agent file-edit tools save changes, before a commit or push. It automatically follows the latest edited file, with a file selector, added/removed lines, and old/new line numbers. Selecting a file stops automatic file switching; **Follow latest** resumes it. Each update is a cumulative diff against the run's base, not simulated keystrokes or an application preview. Up to 20 recent file/run pairs are kept in the panel. Snapshots are redacted before streaming, limited to 160 lines / roughly 16 KB per edit and 512 KB per run; unavailable, binary, truncated and legacy filename-only events are explicit. Command-generated filesystem changes are not captured by these edit-tool events.

Run details also expose **Live Workspace** tabs: Activity, Terminal, Files, Diff, Preview, Evidence and Intelligence. These use real retained events; there is no fabricated typing/progress. Preview execution requires a configured private gateway, Docker, project push permission, a published commit and explicit approval. It opens the app on a separate per-preview origin through a single-use link, not a publicly exposed container port. The initial preview supports Node-enabled images and GET/HEAD only, not WebSockets or application login sessions. Browser checks require separate screenshot consent and record desktop/mobile smoke/accessibility results. Evidence supports replay/export and authenticated artifact downloads; screenshots may contain sensitive project content. Intelligence search records the source commit and labels component/test suggestions as advisory. Missing or expired evidence is not treated as a pass.

Project **Quality** imports are operator-supplied evidence, not live scanner execution. **Monitoring** uses a generic normalized webhook adapter, not native Sentry/Azure Monitor integration or scheduled probing. Webhooks only create proposals. **Insights** drafts notes from merged runs, retains missing/unmet requirement claims, and requires a separate checklist confirmation before Super admin publication. Publication is internal only; it does not deploy or create a GitHub Release. Configured quality gates apply to bundle publication without changing existing push/PR/dispatch behavior. Analytics distinguish observed workflows, reported health and estimated token prices; missing evidence remains unavailable.

## Local setup

### Prerequisites

Node.js 22+ and a running `sdlc-admin` API (see [sdlc-admin/README.md](../sdlc-admin/README.md)). Dependencies are installed once from the repository root with `npm install`.

### Run

```powershell
cd SDLC-Agent
npm run dev --workspace sdlc-ui        # http://localhost:3000
```

The API is expected at `http://localhost:8000`. In development the API accepts the UI from ports 3000–3009; if you run the UI on another port (`npx --workspace sdlc-ui next dev -p 3001`), also set `app.frontend_url` in `config/config.yaml` so sign-in returns to that port.

The first visit to each page compiles it, which can take a few seconds on Windows.

### Environment variables

| Variable               | Default                 | Purpose                                                                                                      |
| ---------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `NEXT_PUBLIC_API_URL`  | `http://localhost:8000` | API base URL as seen from the browser. Inlined at build time, so it is a build argument for the Docker image |
| `NEXT_PUBLIC_DEV_USER` | `dev@example.com`       | Email used by the development-only "continue without a password" button                                      |
| `NEXT_DIST_DIR`        | `.next`                 | Separate build folder, e.g. `.next-build`, so `next build` can run next to `next dev`                        |

### Scripts

| Script                                        | What it does                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------- |
| `npm run dev` / `npm run build` / `npm start` | Develop on port 3000, production build (standalone output), serve the build |
| `npm run typecheck` / `npm run lint`          | `tsc --noEmit` / ESLint (Next.js, React hooks rules)                        |
| `npm test`                                    | Vitest unit tests (`src/**/*.test.ts(x)`)                                   |
| `npm run test:e2e`                            | Playwright end-to-end suite                                                 |

## Project structure

| Path                  | What lives there                                                                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/`            | App Router pages; `(workspace)/` holds the signed-in area that shares the sidebar shell                                                                                                                    |
| `src/app/components/` | App components: workspace shell and team switcher, chat composer / markdown / plan card / tool steps, repository picker, role select, invite form, audit log, run preview, status screens, command palette |
| `src/components/ui/`  | shadcn/ui primitives                                                                                                                                                                                       |
| `src/lib/`            | API clients and types, role labels, formatting (relative time, durations, browser names), redirects                                                                                                        |
| `e2e/`                | Playwright specs, fake Azure Boards server, global setup                                                                                                                                                   |

## End-to-end tests

The Playwright suite covers sign-in with email and password → skipping onboarding → a chat message with a streamed reply → starting a fix run from chat → the run detail page. No model keys or trackers are needed:

- **Fake model provider:** the test API runs with `AGENT_PROVIDER=fake`; it streams `Echo: <message>` and calls a tool when a message contains `[[tool:<name> {json input}]]`.
- **Fake Azure Boards** (`e2e/fake-boards.mjs`, port 4010) answers work-item reads, so `start_fix` can snapshot a ticket; the run then fails at cloning, which is enough to check the run is created and rendered.
- **Seed** (`npm run e2e:seed --workspace sdlc-admin`): creates or resets `e2e@example.com` / `E2e#Pass2026!`, the "E2E Project" and its integration; Playwright's global setup runs it unless `E2E_SKIP_SEED=1`. An explicit isolated `DATABASE_URL` must be set before imports (global setup maps `E2E_DATABASE_URL`); it never implicitly uses the application database.

```powershell
cd sdlc-ui
npx playwright install chromium        # once
$env:E2E_DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/sdlc_agent_e2e"; npx playwright test
```

Playwright starts its own API on port 8100 and UI on port 3100 (`NEXT_DIST_DIR=.next-e2e`), so it runs next to your dev servers. Overrides: `E2E_API_URL`, `E2E_BASE_URL`, `E2E_BOARDS_URL`, `E2E_EMAIL`, `E2E_PASSWORD`, `E2E_PROJECT`, `E2E_UI_COMMAND`.

## Deployment

`sdlc-ui/Dockerfile` builds the Next.js standalone server (port 3000, non-root). Pass `NEXT_PUBLIC_API_URL` as a build argument with the public API URL, and add the UI's https origin to the API's `cors.origins`.
