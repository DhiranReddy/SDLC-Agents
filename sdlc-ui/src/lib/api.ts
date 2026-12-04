import { toast } from "sonner";
import { safeErrorCode, safeRequestId } from "./error-reference";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

const ACCESS_TOKEN_KEY = "sdlc.access_token";
const CONTEXT_KEY = "sdlc.auth_context";
const TEAM_EVENT_KEY = "sdlc.team_change";

export type ConnectionProvider = "github" | "azure_devops" | "atlassian";
export type RepositoryProvider = "github" | "azure_devops";
export type TicketProvider = "jira" | "azure_boards";
export type ChannelKind = "slack" | "teams" | "telegram" | "outlook" | "gmail" | "resend";
export type NotificationEvent = "fix_started" | "input_needed" | "fix_prepared" | "fix_ready" | "fix_failed" | "pr_raised" | "pr_merged" | "pr_closed" | "review_approved" | "review_changes_requested";

export interface InboxNotification {
  id: string;
  org_id: string;
  run_id: string;
  event: NotificationEvent;
  project: string;
  ticket_id: string;
  ticket_title: string;
  created_at: string;
  read_at: string | null;
}

export interface Connection {
  id: string;
  provider: ConnectionProvider;
  account_name: string | null;
  scopes: string | null;
  metadata: Record<string, unknown>;
  connected_at: string;
}

export interface JiraProjectOption {
  id: string;
  key: string;
  name: string;
  cloud_id: string;
  site_url: string;
  site_name: string;
}

export interface GitHubAppStatus {
  configured: boolean;
  install_url: string | null;
  installation: { installation_id: string; account_id: string; account_login: string; account_type: "User" | "Organization" } | null;
}

export type SignInMethod = "google" | "github" | "password";

/** Team roles: level 1 Super admin, level 2 Solution developer, level 3 Contributor. */
export type Role = "super_admin" | "developer" | "contributor";

/** What the current user may do in their current team (from /auth/me). */
export interface Permissions {
  create_team: boolean;
  manage_team: boolean;
  onboard_projects: boolean;
  start_fix: boolean;
  push_branch: boolean;
  raise_pr: boolean;
  close_pr: boolean;
  view_activity: boolean;
}

export interface TeamSummary {
  id: string;
  name: string;
  role: Role;
  is_personal: boolean;
  is_current: boolean;
  member_count: number;
  project_count: number;
  created_at: string;
}

export interface CurrentUser {
  id: string;
  email: string;
  name: string | null;
  picture_url: string | null;
  account_role: "admin_user";
  /** Role in the current team. */
  role: Role;
  role_label: string;
  permissions: Permissions;
  /** Every team the user belongs to. */
  teams: TeamSummary[];
  /** The current team. */
  org: { id: string; name: string; domain: string | null; is_personal: boolean };
  sign_in_methods: SignInMethod[];
  email_verified?: boolean;
  connections: Array<Pick<Connection, "provider" | "account_name" | "connected_at">>;
  session: {
    id: string;
    access_ttl_minutes: number;
    refresh_idle_days: number;
    refresh_max_days: number;
  };
}

export interface Project {
  id: string;
  name: string;
  description: string | null;
  default_branch: string;
  created_at: string;
  repository: {
    provider: RepositoryProvider;
    url: string;
    owner: string;
    azure_project: string | null;
    name: string;
    branches: string[];
  };
  ticket_system: {
    provider: TicketProvider;
    site_url: string;
    project_key: string;
  } | null;
  run_config: {
    stack?: string;
    languages?: string[];
    image?: string;
    install?: string | null;
    build?: string | null;
    lint?: string | null;
    test?: string | null;
  };
  policy: {
    max_files_changed?: number;
    max_lines_changed?: number;
    protected_paths?: string[];
    max_attempts?: number;
    start_roles?: Role[];
    push_roles?: Role[];
    pull_request_roles?: Role[];
  };
  repo_memory: string;
}

export interface TicketAutomationSnapshot {
  provider: TicketProvider;
  ticket_id: string;
  url: string | null;
  title: string;
  type: string | null;
  status: string | null;
  priority: string | null;
  severity: string | null;
  assignee: string | null;
  reporter: string | null;
  labels: string[];
  created_at: string | null;
  updated_at: string | null;
  description: string | null;
  acceptance_criteria: string | null;
  steps_to_reproduce: string | null;
  comments: Array<{ author: string | null; created_at: string | null; body: string }>;
  attachments: unknown[];
  related: unknown[];
  raw: Record<string, unknown>;
}

export interface TicketAutomationProposal {
  id: string;
  org_id: string;
  project_id: string;
  project_name: string;
  integration_id: string;
  provider: TicketProvider;
  external_id: string;
  trigger_label: string;
  content_hash: string;
  ticket_snapshot: TicketAutomationSnapshot;
  source_delivery_id: string;
  status: "pending" | "approving" | "started" | "rejected" | "stale";
  run_id: string | null;
  approved_by_id: string | null;
  rejected_by_id: string | null;
  created_at: string;
  reviewed_at: string | null;
  approved_by_email: string | null;
  rejected_by_email: string | null;
  start_roles: string[] | null;
}

export interface TicketAutomationConfiguration {
  enabled: boolean;
  trigger_label: string;
}

export interface PullRequestFeedback {
  kind: "review" | "comment";
  author: string | null;
  body: string;
  path: string | null;
  line: number | null;
  created_at: string | null;
  url: string | null;
}

export interface ReleaseEvidence {
  id: string;
  version: string;
  environment: string;
  status: "succeeded" | "failed" | "rolled_back";
  commit_sha: string | null;
  deployment_url: string | null;
  released_at: string;
  created_at: string;
  recorded_by: string | null;
}

export interface HealthEvidence {
  id: string;
  release_id: string | null;
  service: string;
  status: "healthy" | "degraded" | "unhealthy" | "unknown";
  summary: string;
  observed_at: string;
  created_at: string;
  recorded_by: string | null;
}

export interface DeliveryConfig {
  workflow: string;
  environments: string[];
}

export interface DeliveryInput {
  operation: "deploy" | "rollback" | "health_check";
  environment: string;
  version: string;
  commit_sha: string;
}

export interface DeliveryAction extends DeliveryInput {
  id: string;
  project_id: string;
  workflow_id: string;
  workflow_ref: string;
  workflow_sha: string;
  status: "pending" | "dispatching" | "queued" | "in_progress" | "completed" | "unknown" | "cancelled";
  provider_run_id: string | null;
  provider_url: string | null;
  conclusion: string | null;
  error: string | null;
  requested_by_id: string | null;
  approved_by_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccessibleRepository {
  full_name: string;
  url: string;
  default_branch: string | null;
  private: boolean;
  organization: string | null;
  description: string | null;
  language: string | null;
  updated_at: string | null;
  can_push: boolean | null;
  archived: boolean;
}

export interface RepositoryListing {
  items: AccessibleRepository[];
  truncated: boolean;
  manage_access_url: string | null;
}

export interface AuthProviders {
  google: boolean;
  github: boolean;
  password: boolean;
  dev_login: boolean;
}

export interface NotificationChannel {
  id: string;
  project_id: string | null;
  kind: ChannelKind;
  name: string;
  events: string[];
  is_enabled: boolean;
  created_at: string;
  connection_method: "manual" | "slack_oauth" | "telegram_pairing";
  destination: string | null;
  last_tested_at: string | null;
  last_error: string | null;
}

export interface NotificationConnectionOptions {
  name: string;
  project_id: string | null;
  events: string[];
}

export interface NotificationConnectionStatus {
  slack: { available: boolean; reason: string | null };
  telegram: { available: boolean; reason: string | null };
}

export interface WorkspaceReadiness {
  checked_at: string;
  sandbox: { state: "reachable" | "unavailable"; detail: string };
  model: { state: "configured" | "missing"; detail: string };
}

export interface TelegramPairing {
  state: "waiting" | "ready";
  destination: string | null;
  expires_at: string;
}

export interface ChatSession {
  id: string;
  user_id: string;
  is_read_only: boolean;
  title: string;
  project_id: string | null;
  ticket_id: string | null;
  is_pinned: boolean;
  created_at: string;
  updated_at: string;
}

export interface ChatAttachment {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
}

export interface ChatToolCall {
  name: string;
  label: string;
  ok: boolean;
  summary: string;
}

export type PlanStatus = "pending" | "approved" | "rejected" | "superseded";

export interface ChatPlan {
  ticket_id?: string;
  user_request?: {
    title: string;
    description: string;
    kind: "bug" | "feature" | "enhancement" | "task";
    acceptance_criteria?: string[];
  };
  project_name: string;
  summary: string;
  steps: string[];
  files: string[];
  tests: string[];
  risks: string[];
  status: PlanStatus;
  note?: string | null;
  decided_at?: string;
}

export interface ChatPullRequestApproval {
  run_id: string;
  branch: string;
  base_branch: string;
  manual_url?: string;
  revision?: string;
}

export interface ChatPushApproval {
  run_id: string;
  revision: string;
  base_branch: string;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  run_id: string | null;
  model?: string | null;
  kind?: "text" | "plan";
  /** Plan details, tool steps, or publishing actions awaiting explicit confirmation. */
  data?: (Partial<ChatPlan> & { tool_calls?: ChatToolCall[]; pull_request?: ChatPullRequestApproval; push_approval?: ChatPushApproval }) | null;
  input_tokens?: number;
  output_tokens?: number;
  attachments?: ChatAttachment[];
  created_at: string;
}

export interface ChatToolEvent {
  id: string;
  name: string;
  label: string;
  status: "running" | "done" | "error";
  summary: string;
}

export interface ChatStreamHandlers {
  onUser?: (message: ChatMessage) => void;
  onDelta?: (text: string) => void;
  onTool?: (event: ChatToolEvent) => void;
  onPlan?: (message: ChatMessage) => void;
  onDone?: (message: ChatMessage) => void;
  /** The agent could not finish; `reply` is the stored apology when there is one. */
  onError?: (message: string, reply: ChatMessage | null) => void;
}

export interface ChatModel {
  id: string;
  label: string;
  is_default: boolean;
  provider?: "anthropic" | "azure_openai" | "openai_compatible" | "huggingface" | "copilot";
}

export interface ToolGroup {
  id: string;
  label: string;
  description: string;
  tools: string[];
}

export interface ChatOptions {
  models: ChatModel[];
  model_connections: {
    anthropic: { connected: boolean; model_count: number };
    github_copilot: { connected: boolean; account_name: string | null; model_count: number; error: string | null };
  };
  mcp_servers: Array<{ id: string; label: string; description: string; external?: boolean; tools?: string[]; tool_groups: ToolGroup[] }>;
  external_mcp_url: string;
}

export interface SendChatOptions {
  model?: string;
  tool_groups?: string[];
  /** Ids of the organisation's external MCP servers to include; omitted includes all enabled. */
  mcp_servers?: string[];
  project_id?: string | null;
  attachment_ids?: string[];
}

export interface ChatProgress {
  id: number;
  run_id: string;
  step: string;
  level: string;
  message: string;
  data?: unknown;
  created_at: string;
}

export type RunStatus =
  | "queued"
  | "cloning"
  | "preparing"
  | "fixing"
  | "verifying"
  | "pushing"
  | "needs_input"
  | "prepared"
  | "ready_for_test"
  | "failed"
  | "cancelled"
  | "pr_raised"
  | "merged"
  | "closed";

export interface Run {
  id: string;
  project_id: string;
  project_name: string;
  status: RunStatus;
  review_revision: string | null;
  review_status: "pending" | "approved" | "changes_requested" | null;
  ticket: {
    id: string;
    title: string;
    url: string | null;
    status: string | null;
    acceptance_criteria: string | null;
    source?: "ticket" | "user_request";
    request?: {
      kind: "bug" | "feature" | "enhancement" | "task";
      description: string;
    } | null;
  };
  instructions: string | null;
  model_id?: string | null;
  base_branch: string;
  branch: string | null;
  commit_sha: string | null;
  attempts: number;
  summary: string | null;
  root_cause: string | null;
  test_instructions: string | null;
  changed_files: Array<{ path: string; added: number; removed: number }>;
  check_results: Array<{
    name: string;
    status: string;
    command: string | null;
    exit_code: number | null;
    duration_seconds: number;
    output: string;
  }>;
  pr_url: string | null;
  pr_number: number | null;
  error: string | null;
  usage: { input_tokens: number; output_tokens: number };
  chat_session_id: string | null;
  requested_by_id: string | null;
  requested_by: { email: string; name: string | null } | null;
  pushed_by_email: string | null;
  pr_raised_by_email: string | null;
  pr_closed_by_email: string | null;
  /** A contributor's prepared fix is stored and can be pushed later. */
  has_saved_fix: boolean;
  requirements_evidence: {
    truncated: boolean;
    items: Array<{
      criterion: string;
      status: "unaddressed" | "claimed" | "evidence_recorded" | "not_met";
      explanation: string | null;
      implementation_paths: string[];
      test_paths: string[];
      test_check: "passed" | "failed" | "not_run";
    }>;
  };
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface RunDiff {
  available: boolean;
  diff: {
    truncated: boolean;
    files: Array<{
      path: string;
      previous_path: string | null;
      binary: boolean;
      lines: Array<{ kind: "context" | "added" | "removed" | "hunk"; old_line: number | null; new_line: number | null; text: string }>;
    }>;
  } | null;
}

export interface RecoveryRun {
  id: string;
  project_name: string;
  title: string;
  status: RunStatus;
  branch: string | null;
  error: string | null;
  last_error: string | null;
  created_at: string;
  last_progress_at: string;
  stale: boolean;
  has_live_job: boolean;
  can_stop: boolean;
  job_id: number | null;
  job_status: string | null;
  attempts: number | null;
}

export interface RecoveryEvent {
  id: number;
  job_id: number | null;
  event: string;
  message: string;
  created_at: string;
}

interface SessionTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_at: string;
  refresh_expires_at: string;
  user: Pick<CurrentUser, "id" | "email" | "name" | "picture_url" | "org" | "role">;
}

export function accessToken(): string | null {
  return typeof window === "undefined" ? null : window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

let contextVersion = 0;
let currentSessionId: string | null = null;
let currentIdentity: { userId: string; teamId: string } | null = null;
const contextListeners = new Set<() => void>();
const activeReaders = new Set<ReadableStreamDefaultReader<Uint8Array>>();
const responseContexts = new WeakMap<Response, ReturnType<typeof snapshot>>();

function invalidateContext(notify = true): void {
  contextVersion++;
  for (const reader of activeReaders) void reader.cancel().catch(() => undefined);
  if (notify) for (const listener of contextListeners) listener();
}

function contextStamp(): string | null {
  return typeof window === "undefined" ? null : window.localStorage.getItem(CONTEXT_KEY);
}

function snapshot(sessionId = currentSessionId) {
  const teamEvent = typeof window === "undefined" ? null : window.localStorage.getItem(TEAM_EVENT_KEY);
  let teamStamp: string | null = null;
  try {
    if (teamEvent && sessionId && (JSON.parse(teamEvent) as { sessionId?: string }).sessionId === sessionId) teamStamp = teamEvent;
  } catch { /* Ignore malformed events. */ }
  return { version: contextVersion, stamp: contextStamp(), teamStamp, sessionId };
}

function assertContext(context: ReturnType<typeof snapshot>): void {
  const now = snapshot(context.sessionId);
  if (context.version !== now.version || context.stamp !== now.stamp || context.teamStamp !== now.teamStamp) {
    throw new DOMException("The account or team changed. Please try again.", "AbortError");
  }
}

export function publishAccountChange(): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(CONTEXT_KEY, `${Date.now()}-${Math.random()}`);
  currentSessionId = null;
  currentIdentity = null;
  invalidateContext(false);
}

/** Call after a server-side team change, before opening the new workspace. */
export function publishTeamChange(): void {
  if (typeof window === "undefined") return;
  if (currentSessionId) {
    window.localStorage.setItem(TEAM_EVENT_KEY, JSON.stringify({ sessionId: currentSessionId, nonce: `${Date.now()}-${Math.random()}` }));
  }
  invalidateContext(false);
}

export function subscribeContextChange(listener: () => void): () => void {
  contextListeners.add(listener);
  return () => { contextListeners.delete(listener); };
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === CONTEXT_KEY) {
      currentSessionId = null;
      currentIdentity = null;
      invalidateContext();
    } else if (event.key === TEAM_EVENT_KEY && event.newValue) {
      try {
        const change = JSON.parse(event.newValue) as { sessionId?: string };
        if (currentSessionId && change.sessionId === currentSessionId) invalidateContext();
      } catch { /* Ignore malformed events. */ }
    }
  });
}

export function clearSession(): void {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(ACCESS_TOKEN_KEY);
    publishAccountChange();
  }
}

let refreshInFlight: { context: ReturnType<typeof snapshot>; promise: Promise<SessionTokenResponse | null> } | null = null;

/** Endpoints that work without a session; a 401 from these is an answer, not an expired session. */
const ANONYMOUS_AUTH_PATHS = new Set([
  "/auth/login",
  "/auth/signup",
  "/auth/dev-login",
  "/auth/refresh",
  "/auth/providers",
  "/auth/logout",
  "/auth/verify-email",
  "/auth/password/forgot",
  "/auth/password/reset",
]);

let sessionExpiring = false;
let navigateToLogin: ((href: string) => void) | null = null;

/** Lets the app route to the login page client-side (keeping the toast) instead of a full page load. */
export function setSessionExpiredNavigator(navigate: ((href: string) => void) | null): void {
  navigateToLogin = navigate;
}

/**
 * Called when an authenticated request still gets 401 after a refresh attempt: clears the token, shows one toast
 * and sends the user to sign in, returning them to the current page afterwards. Runs once until the next sign-in.
 */
export function handleSessionExpired(): void {
  if (typeof window === "undefined" || sessionExpiring) return;
  clearSession();
  const { pathname, search } = window.location;
  if (pathname === "/login" || pathname.startsWith("/auth/")) return;
  sessionExpiring = true;
  toast.error("Your session expired — sign in again", { id: "session-expired" });
  const href = `/login?redirect_to=${encodeURIComponent(`${pathname}${search}`)}`;
  if (navigateToLogin) navigateToLogin(href);
  else window.location.assign(href);
}

function isAuthenticatedPath(path: string): boolean {
  return !ANONYMOUS_AUTH_PATHS.has(path.split("?")[0]);
}

function storeSession(session: SessionTokenResponse, accountChange = false): SessionTokenResponse {
  window.localStorage.setItem(ACCESS_TOKEN_KEY, session.access_token);
  if (accountChange) publishAccountChange();
  sessionExpiring = false;
  return session;
}

async function refreshSession(): Promise<SessionTokenResponse | null> {
  const context = snapshot();
  if (refreshInFlight) {
    try {
      assertContext(refreshInFlight.context);
      return refreshInFlight.promise;
    } catch { /* An older refresh must not be shared with a new context. */ }
  }
  const promise = (async () => {
    const token = accessToken();
    const response = await contextFetch(context, `${API_URL}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    assertContext(context);
    if (!response.ok) return null;
    const session = (await response.json()) as SessionTokenResponse;
    assertContext(context);
    if (currentIdentity && session.user && (session.user.id !== currentIdentity.userId || session.user.org.id !== currentIdentity.teamId)) {
      clearSession();
      invalidateContext();
      throw new DOMException("The account or team changed. Please sign in again.", "AbortError");
    }
    if (accessToken() !== token) {
      const currentToken = accessToken();
      if (!currentToken) throw new DOMException("The account or team changed. Please try again.", "AbortError");
      return { ...session, access_token: currentToken };
    }
    return storeSession(session);
  });
  const pending = promise();
  refreshInFlight = { context, promise: pending };
  try {
    return await pending;
  } finally {
    if (refreshInFlight?.promise === pending) refreshInFlight = null;
  }
}

/** Authenticated JSON request to the API; feature modules in src/lib build on this. */
export class ApiError extends Error {
  public readonly requestId?: string;
  public readonly code?: string;

  constructor(message: string, public readonly status: number, requestId?: string, code?: string) {
    const reference = safeRequestId(requestId);
    super(reference ? `${message} (Reference: ${reference})` : message);
    this.name = "ApiError";
    this.requestId = reference;
    this.code = safeErrorCode(code);
  }
}

async function contextFetch(context: ReturnType<typeof snapshot>, input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    assertContext(context);
    if (init.signal?.aborted || (error !== null && typeof error === "object" && "name" in error && error.name === "AbortError")) throw error;
    throw new ApiError("Unable to reach the server. Check your connection and try again.", 0);
  }
}

export async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const context = snapshot();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = accessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await contextFetch(context, `${API_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store",
  });
  assertContext(context);

  if (response.status === 401 && retry && isAuthenticatedPath(path)) {
    // Once the session is known to be gone, skip further refresh attempts from parallel requests.
    if (!sessionExpiring) {
      const refreshed = token && accessToken() !== token ? null : await refreshSession();
      assertContext(context);
      if (refreshed || (token && accessToken() && accessToken() !== token)) return request<T>(path, init, false);
    }
    if (token) handleSessionExpired();
  }
  if (!response.ok) {
    const error = await responseError(response);
    assertContext(context);
    throw error;
  }
  if (response.status === 204) return undefined as T;
  const result = (await response.json()) as T;
  assertContext(context);
  return result;
}

export async function responseError(response: Response, fallback = response.statusText || "Request failed"): Promise<ApiError> {
  const context = responseContexts.get(response);
  if (context) assertContext(context);
  let detail = fallback;
  let requestId = safeRequestId(response.headers.get("x-request-id"));
  let code: string | undefined;
  try {
    const body = (await response.json()) as { detail?: unknown; request_id?: unknown; code?: unknown };
    requestId = safeRequestId(body.request_id) ?? requestId;
    code = safeErrorCode(body.code);
    if (typeof body.detail === "string") detail = body.detail;
    else if (Array.isArray(body.detail)) {
      detail = body.detail.map((item) => (item && typeof item === "object" && "message" in item ? String(item.message) : String(item))).join("; ");
    }
  } catch {
    // Keep the HTTP status when the server does not return JSON.
  }
  if (context) assertContext(context);
  return new ApiError(detail, response.status, requestId, code);
}

/** fetch with the bearer token, refreshing the session once on 401; the caller reads the body. */
export async function authorizedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const context = snapshot();
  const makeRequest = (token: string | null) => {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return contextFetch(context, `${API_URL}${path}`, { ...init, headers, credentials: "include", cache: "no-store" });
  };
  const token = accessToken();
  let response = await makeRequest(token);
  assertContext(context);
  if (response.status === 401) {
    const session = sessionExpiring ? null : token && accessToken() !== token ? null : await refreshSession();
    assertContext(context);
    const nextToken = token && accessToken() !== token ? accessToken() : session?.access_token;
    if (nextToken) response = await makeRequest(nextToken);
    else if (token) handleSessionExpired();
  }
  assertContext(context);
  responseContexts.set(response, context);
  return response;
}

export async function responseBlob(response: Response): Promise<Blob> {
  const context = responseContexts.get(response) ?? snapshot();
  assertContext(context);
  const blob = await response.blob();
  assertContext(context);
  return blob;
}

/** Parses one Server-Sent Events frame ("event:" + JSON "data:"); null for comments, empty or malformed frames. */
export function parseSseFrame(frame: string): { event: string; data: unknown } | null {
  let eventType = "message";
  const data: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith("event:")) eventType = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (!data.length) return null;
  try {
    return { event: eventType, data: JSON.parse(data.join("\n")) as unknown };
  } catch {
    return null;
  }
}

/** Reads Server-Sent Events frames ("event:" + JSON "data:") until the stream ends or is aborted. */
export async function readEvents(response: Response, onEvent: (event: string, data: unknown) => void, signal: AbortSignal): Promise<void> {
  if (!response.body) throw new Error("The server did not return a stream");
  const reader = response.body.getReader();
  const context = responseContexts.get(response) ?? snapshot();
  assertContext(context);
  activeReaders.add(reader);
  const decoder = new TextDecoder();
  let buffer = "";
  const consume = (frame: string) => {
    const parsed = parseSseFrame(frame);
    // Malformed frames are ignored and the stream keeps being read.
    assertContext(context);
    if (parsed && !signal.aborted) onEvent(parsed.event, parsed.data);
  };
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      assertContext(context);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) consume(frame);
    }
    if (!signal.aborted && buffer.trim()) consume(buffer);
  } finally {
    activeReaders.delete(reader);
    await reader.cancel().catch(() => undefined);
  }
}

const fileToBase64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });

export const json = (value: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(value),
});

export type OnboardingStep = "source" | "jira" | "team" | "complete";

export const api = {
  refreshSession,
  providers: () => request<AuthProviders>("/auth/providers", {}, false),
  signUp: async (body: { name: string; email: string; password: string }) =>
    storeSession(await request<SessionTokenResponse>("/auth/signup", json(body), false), true),
  signIn: async (body: { email: string; password: string }) => storeSession(await request<SessionTokenResponse>("/auth/login", json(body), false), true),
  devSignIn: async (email: string) => storeSession(await request<SessionTokenResponse>("/auth/dev-login", json({ email }), false), true),
  me: async (): Promise<CurrentUser> => {
    const teamEvent = typeof window === "undefined" ? null : window.localStorage.getItem(TEAM_EVENT_KEY);
    const user = await request<CurrentUser>("/auth/me");
    const latestTeamEvent = typeof window === "undefined" ? null : window.localStorage.getItem(TEAM_EVENT_KEY);
    if (teamEvent !== latestTeamEvent && latestTeamEvent) {
      try {
        if ((JSON.parse(latestTeamEvent) as { sessionId?: string }).sessionId === user.session.id) return api.me();
      } catch { /* Ignore malformed events. */ }
    }
    currentSessionId = user.session.id;
    currentIdentity = { userId: user.id, teamId: user.org.id };
    return user;
  },
  onboarding: () => request<{ step: OnboardingStep }>("/auth/onboarding"),
  updateOnboarding: (step: OnboardingStep) => request<{ step: OnboardingStep }>("/auth/onboarding", { ...json({ step }), method: "PATCH" }),
  logoutAll: () => request<{ revoked_sessions: number }>("/auth/logout-all", json({})),
  logout: async () => {
    const context = snapshot();
    try {
      await request<void>("/auth/logout", json({}));
    } finally {
      assertContext(context);
      clearSession();
    }
  },
  connections: () => request<{ items: Connection[] }>("/connections"),
  githubApp: () => request<GitHubAppStatus>("/connections/github-app"),
  associateGitHubApp: (installation_id: string) => request<GitHubAppStatus>("/connections/github-app", { ...json({ installation_id }), method: "PUT" }),
  removeGitHubApp: () => request<void>("/connections/github-app", { method: "DELETE" }),
  authorizeConnection: (provider: ConnectionProvider, redirectTo = "/onboarding") =>
    request<{ authorize_url: string }>(`/connections/${provider}/authorize?redirect_to=${encodeURIComponent(redirectTo)}`),
  deleteConnection: (provider: ConnectionProvider) => request<void>(`/connections/${provider}`, { method: "DELETE" }),
  repositories: (provider: RepositoryProvider) => request<RepositoryListing>(`/connections/${provider}/repositories`),
  jiraProjects: () => request<{ items: JiraProjectOption[] }>("/connections/atlassian/projects"),
  branches: (provider: RepositoryProvider, repositoryUrl: string) =>
    request<{ items: string[]; default_branch: string | null }>(`/connections/${provider}/branches?repository_url=${encodeURIComponent(repositoryUrl)}`),
  projects: () => request<{ items: Project[] }>("/list-onboarded-projects"),
  updateProjectSettings: (
    id: string,
    body: {
      default_branch: string;
      policy: NonNullable<Project["policy"]>;
      repo_memory: string;
    },
  ) => request<Project>(`/projects/${id}/settings`, { ...json(body), method: "PATCH" }),
  ticketAutomationConfig: (projectId: string) =>
    request<{ config: TicketAutomationConfiguration; ticket_provider: TicketProvider | null }>(`/projects/${projectId}/ticket-automation`),
  updateTicketAutomationConfig: (projectId: string, config: TicketAutomationConfiguration) =>
    request<{ config: TicketAutomationConfiguration; ticket_provider: TicketProvider | null }>(
      `/projects/${projectId}/ticket-automation`,
      { ...json(config), method: "PUT" },
    ),
  ticketAutomationProposals: (status?: TicketAutomationProposal["status"]) =>
    request<{ items: TicketAutomationProposal[] }>(`/ticket-automation/proposals${status ? `?status=${status}` : ""}`),
  approveTicketAutomationProposal: (proposalId: string) =>
    request<{ proposal_id: string; run_id: string; status: "started" }>(`/ticket-automation/proposals/${proposalId}/approve`, json({})),
  rejectTicketAutomationProposal: (proposalId: string) =>
    request<{ proposal_id: string; status: "rejected" }>(`/ticket-automation/proposals/${proposalId}/reject`, json({})),
  onboardProject: (body: {
    project_name: string;
    description?: string;
    provider: RepositoryProvider;
    repository_url: string;
    branches: string[];
    default_branch: string;
  }) =>
    request<Project>("/user-project-onboarding", {
      ...json(body),
    }),
  connectTicketSystem: (body: { project_id: string; provider: TicketProvider; project_key: string; jira_site?: string; azure_organization?: string }) =>
    request<{
      project_id: string;
      provider: TicketProvider;
      site_url: string;
      project_key: string;
      remote_project_name: string;
      acceptance_criteria_field: string | null;
    }>("/project-ticket-integration", json(body)),
  channels: () => request<{ items: NotificationChannel[] }>("/notification-channels"),
  workspaceReadiness: () => request<WorkspaceReadiness>("/workspace/readiness"),
  notificationConnectionStatus: () => request<NotificationConnectionStatus>("/notification-connections/status"),
  startNotificationConnection: (provider: "slack" | "telegram", body: NotificationConnectionOptions) =>
    request<{ id: string; authorize_url: string; expires_at: string }>(`/notification-connections/${provider}/start`, json(body)),
  telegramPairing: (id: string) => request<TelegramPairing>(`/notification-connections/telegram/${id}`),
  confirmTelegramPairing: (id: string) => request<NotificationChannel>(`/notification-connections/telegram/${id}/confirm`, json({})),
  cancelTelegramPairing: (id: string) => request<void>(`/notification-connections/telegram/${id}`, { method: "DELETE" }),
  updateChannel: (id: string, body: NotificationConnectionOptions & { is_enabled: boolean }) =>
    request<NotificationChannel>(`/notification-channels/${id}`, { ...json(body), method: "PATCH" }),
  createChannel: (body: { kind: ChannelKind; name: string; target: string; project_id?: string | null; events?: string[] }) =>
    request<NotificationChannel>("/notification-channels", json(body)),
  testChannel: (id: string) => request<{ sent: boolean }>(`/notification-channels/${id}/test`, json({})),
  deleteChannel: (id: string) => request<void>(`/notification-channels/${id}`, { method: "DELETE" }),
  notificationInbox: (limit = 50) => request<{ items: InboxNotification[]; unread: number }>(`/notifications/inbox?limit=${limit}`),
  notificationPreferences: () => request<{ items: Array<{ event: NotificationEvent; enabled: boolean }> }>("/notifications/preferences"),
  updateNotificationPreferences: (enabled_events: NotificationEvent[]) =>
    request<{ items: Array<{ event: NotificationEvent; enabled: boolean }> }>("/notifications/preferences", { ...json({ enabled_events }), method: "PUT" }),
  markNotificationRead: (id: string) => request<void>(`/notifications/inbox/${id}/read`, { method: "PATCH" }),
  markAllNotificationsRead: () => request<void>("/notifications/inbox/read-all", json({})),
  chatSessions: (search?: string) => request<{ items: ChatSession[] }>(`/chat/sessions${search?.trim() ? `?search=${encodeURIComponent(search.trim())}` : ""}`),
  pinChatSession: (id: string, pinned: boolean) => request<ChatSession>(`/chat/sessions/${id}/pin`, { ...json({ pinned }), method: "PUT" }),
  chatOptions: () => request<ChatOptions>("/chat/options"),
  connectAnthropicModel: (api_key: string) =>
    request<{ connected: true; model_count: number }>("/model-connections/anthropic", { ...json({ api_key }), method: "PUT" }),
  disconnectAnthropicModel: () => request<void>("/model-connections/anthropic", { method: "DELETE" }),
  deleteChatSession: (id: string) => request<void>(`/chat/sessions/${id}`, { method: "DELETE" }),
  createChatSession: () => request<{ session: ChatSession; messages: ChatMessage[] }>("/chat/sessions", json({})),
  chatMessages: (id: string) => request<{ items: ChatMessage[] }>(`/chat/sessions/${id}/messages?after_id=0`),
  sendChatMessage: (id: string, content: string, options: SendChatOptions = {}) =>
    request<{ items: ChatMessage[] }>(`/chat/sessions/${id}/messages`, json({ content, ...options })),
  streamChat: async (
    sessionId: string,
    afterMessage: number,
    afterEvent: number,
    handlers: {
      onMessage: (message: ChatMessage) => void;
      onProgress: (event: ChatProgress) => void;
    },
    signal: AbortSignal,
  ) => {
    const response = await authorizedFetch(`/chat/sessions/${sessionId}/stream?after_message=${afterMessage}&after_event=${afterEvent}`, {
      headers: { Accept: "text/event-stream" },
      signal,
    });
    if (!response.ok) throw await responseError(response, `Chat stream failed (${response.status})`);
    if (!response.body) throw new Error("The server did not return a stream");
    await readEvents(
      response,
      (event, value) => {
        if (event === "message") handlers.onMessage(value as ChatMessage);
        else if (event === "progress") handlers.onProgress(value as ChatProgress);
      },
      signal,
    );
  },
  /** Sends a message and streams the agent's reply: text as it is written, tool steps, plans, then the stored reply. */
  streamChatMessage: async (sessionId: string, content: string, options: SendChatOptions, handlers: ChatStreamHandlers, signal: AbortSignal) => {
    const response = await authorizedFetch(`/chat/sessions/${sessionId}/messages/stream`, {
      method: "POST",
      headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
      body: JSON.stringify({ content, ...options }),
      signal,
    });
    if (!response.ok) throw await responseError(response);
    let finished = false;
    await readEvents(
      response,
      (event, value) => {
        if (event === "user") handlers.onUser?.(value as ChatMessage);
        else if (event === "delta") handlers.onDelta?.((value as { text: string }).text);
        else if (event === "tool") handlers.onTool?.(value as ChatToolEvent);
        else if (event === "plan") handlers.onPlan?.(value as ChatMessage);
        else if (event === "done") {
          finished = true;
          handlers.onDone?.(value as ChatMessage);
        } else if (event === "error") {
          finished = true;
          const body = value as { message: string; reply: ChatMessage | null };
          handlers.onError?.(body.message, body.reply);
        }
      },
      signal,
    );
    if (signal.aborted) throw new DOMException("The reply was stopped", "AbortError");
    if (!finished) {
      handlers.onError?.("The connection closed before the agent finished. Reload the conversation to see its reply.", null);
    }
  },
  uploadChatAttachment: async (sessionId: string, file: File) => {
    const context = snapshot();
    const data_base64 = await fileToBase64(file);
    assertContext(context);
    return request<ChatAttachment>(
      `/chat/sessions/${sessionId}/attachments`,
      json({ file_name: file.name || "pasted-image.png", mime_type: file.type, data_base64 }),
    );
  },
  deleteChatAttachment: (id: string) => request<void>(`/chat/attachments/${id}`, { method: "DELETE" }),
  /** The file's bytes (the endpoint needs the bearer token, so <img src> cannot load it directly). */
  chatAttachmentBlob: async (id: string) => {
    const response = await authorizedFetch(`/chat/attachments/${id}`);
    if (!response.ok) throw await responseError(response);
    return responseBlob(response);
  },
  decidePlan: (sessionId: string, messageId: number, decision: "approve" | "reject", note?: string) =>
    request<ChatMessage>(`/chat/sessions/${sessionId}/plans/${messageId}/decision`, json({ decision, ...(note ? { note } : {}) })),
  runs: () => request<{ items: Run[] }>("/runs?limit=100"),
  run: (id: string) => request<Run>(`/runs/${id}`),
  startRun: (
    body:
      | { project_id: string; ticket_id: string; instructions?: string }
      | {
          project_id: string;
          user_request: { title: string; description: string; kind: "bug" | "feature" | "enhancement" | "task"; acceptance_criteria?: string[] };
          instructions?: string;
        },
  ) => request<{ run_id: string; project: string; ticket_id: string; ticket_title: string; base_branch: string }>("/runs", json(body)),
  runEvents: (id: string, afterId = 0) => request<{ items: ChatProgress[] }>(`/runs/${id}/events?after_id=${afterId}`),
  streamRunEvents: async (id: string, afterId: number, onProgress: (event: ChatProgress) => void, signal: AbortSignal) => {
    const response = await authorizedFetch(`/runs/${id}/events/stream?after_id=${afterId}`, {
      headers: { Accept: "text/event-stream" },
      signal,
    });
    if (!response.ok) throw await responseError(response, `Run activity stream failed (${response.status})`);
    if (!response.body) throw new Error("The server did not return a stream");
    let complete = false;
    await readEvents(
      response,
      (event, data) => {
        if (event === "progress") onProgress(data as ChatProgress);
        else if (event === "complete") complete = true;
      },
      signal,
    );
    return complete;
  },
  cancelRun: (id: string) => request<Run>(`/runs/${id}/cancel`, json({})),
  /** Pushes a contributor's prepared fix to its feature branch (Solution developer / Super admin). */
  pushRun: (id: string, approval?: { approved: true; revision: string }) => request<Run>(`/runs/${id}/push`, json(approval ? { approval } : {})),
  raisePullRequest: (id: string, approval?: { approved: true; revision: string; branch: string }) =>
    request<{ pr_url: string; pr_number: number | null; already_raised: boolean }>(`/runs/${id}/pull-request`, json(approval ? { approval } : {})),
  /** Closes (abandons) a pull request SDLC Agent raised, without merging (Super admin). */
  closePullRequest: (id: string) => request<Run>(`/runs/${id}/close-pull-request`, json({})),
  retryRun: (id: string, instructions: string) =>
    request<{ run_id: string; source_run_id: string }>(`/runs/${id}/retry`, json({ approved: true, instructions })),
  runDiff: (id: string) => request<RunDiff>(`/runs/${id}/diff`),
  recoveryRuns: (offset = 0) => request<{ items: RecoveryRun[] }>(`/recovery/runs?limit=25&offset=${offset}`),
  recoveryHistory: (id: string) => request<{ items: RecoveryEvent[] }>(`/runs/${id}/recovery`),
  stopAbandonedRun: (id: string, status: RunStatus) =>
    request<{ run_id: string; status: "failed" }>(`/runs/${id}/recover`, json({ approved: true, expected_status: status })),
  pullRequestFeedback: (id: string) => request<{ run_id: string; pull_request_number: number; items: PullRequestFeedback[] }>(`/runs/${id}/review-feedback`),
  followUpRun: (id: string, updateExisting = false) =>
    request<{ run_id: string; source_run_id: string; review_feedback_count: number }>(`/runs/${id}/follow-up`, json({ approved: true, update_existing: updateExisting })),
  syncRunTicket: (id: string, input: { comment?: string; status?: string }) =>
    request<{ run_id: string; ticket_id: string; provider: TicketProvider; comment_posted: boolean; status: string | null }>(
      `/runs/${id}/ticket-sync`,
      json({ approved: true, ...input }),
    ),
  releaseEvidence: (projectId: string) => request<{ items: ReleaseEvidence[] }>(`/projects/${projectId}/releases`),
  recordReleaseEvidence: (
    projectId: string,
    body: {
      version: string;
      environment: string;
      status: ReleaseEvidence["status"];
      commit_sha?: string;
      deployment_url?: string;
      released_at: string;
    },
  ) => request<ReleaseEvidence>(`/projects/${projectId}/releases`, json(body)),
  healthEvidence: (projectId: string) => request<{ items: HealthEvidence[] }>(`/projects/${projectId}/health-evidence`),
  deliveryConfig: (projectId: string) => request<{ config: DeliveryConfig | null; revision: number }>(`/projects/${projectId}/delivery-config`),
  saveDeliveryConfig: (projectId: string, body: DeliveryConfig) =>
    request<{ config: DeliveryConfig; revision: number }>(`/projects/${projectId}/delivery-config`, { ...json(body), method: "PUT" }),
  deliveryActions: (projectId: string) => request<{ items: DeliveryAction[] }>(`/projects/${projectId}/delivery-actions`),
  requestDelivery: (projectId: string, body: DeliveryInput) => request<DeliveryAction>(`/projects/${projectId}/delivery-actions`, json(body)),
  approveDelivery: (projectId: string, actionId: string) =>
    request<DeliveryAction>(`/projects/${projectId}/delivery-actions/${actionId}/approve`, json({ approved: true })),
  refreshDelivery: (projectId: string, actionId: string) =>
    request<DeliveryAction>(`/projects/${projectId}/delivery-actions/${actionId}/refresh`, json({})),
  cancelDelivery: (projectId: string, actionId: string) =>
    request<DeliveryAction>(`/projects/${projectId}/delivery-actions/${actionId}/cancel`, json({})),
  recordHealthEvidence: (
    projectId: string,
    body: {
      release_id?: string;
      service: string;
      status: HealthEvidence["status"];
      summary: string;
      observed_at: string;
    },
  ) => request<HealthEvidence>(`/projects/${projectId}/health-evidence`, json(body)),
};

/** Fetch every page of the run timeline; the server returns at most 500 events per request. */
export async function allRunEvents(id: string): Promise<ChatProgress[]> {
  const events: ChatProgress[] = [];
  let afterId = 0;
  for (;;) {
    const page = await api.runEvents(id, afterId);
    events.push(...page.items);
    if (page.items.length < 500) return events;
    afterId = page.items[page.items.length - 1].id;
  }
}

export function googleLoginUrl(redirectTo: string): string {
  return `${API_URL}/auth/google/login?redirect_to=${encodeURIComponent(redirectTo)}`;
}

export function githubLoginUrl(redirectTo: string): string {
  return `${API_URL}/auth/github/login?redirect_to=${encodeURIComponent(redirectTo)}`;
}
