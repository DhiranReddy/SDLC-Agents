export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

const ACCESS_TOKEN_KEY = "sdlc.access_token";

export type ConnectionProvider = "github" | "azure_devops" | "atlassian";
export type RepositoryProvider = "github" | "azure_devops";
export type TicketProvider = "jira" | "azure_boards";
export type ChannelKind = "slack" | "teams" | "outlook" | "gmail";

export interface Connection {
  id: string;
  provider: ConnectionProvider;
  account_name: string | null;
  scopes: string | null;
  metadata: Record<string, unknown>;
  connected_at: string;
}

export type SignInMethod = "google" | "github" | "password";

export interface CurrentUser {
  id: string;
  email: string;
  name: string | null;
  picture_url: string | null;
  role: string;
  org: { id: string; name: string; domain: string | null };
  sign_in_methods: SignInMethod[];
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
  };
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
}

export interface ChatSession {
  id: string;
  title: string;
  project_id: string | null;
  ticket_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  run_id: string | null;
  created_at: string;
}

export interface ChatProgress {
  id: number;
  run_id: string;
  step: string;
  level: string;
  message: string;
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
  ticket: {
    id: string;
    title: string;
    url: string | null;
    status: string | null;
    acceptance_criteria: string | null;
  };
  instructions: string | null;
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
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface SessionTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_at: string;
  refresh_expires_at: string;
  user: Omit<CurrentUser, "connections" | "session">;
}

function accessToken(): string | null {
  return typeof window === "undefined"
    ? null
    : window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function clearSession(): void {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(ACCESS_TOKEN_KEY);
  }
}

let refreshInFlight: Promise<SessionTokenResponse | null> | null = null;

function storeSession(session: SessionTokenResponse): SessionTokenResponse {
  window.localStorage.setItem(ACCESS_TOKEN_KEY, session.access_token);
  return session;
}

async function refreshSession(): Promise<SessionTokenResponse | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const response = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    if (!response.ok) {
      clearSession();
      return null;
    }
    const session = (await response.json()) as SessionTokenResponse;
    window.localStorage.setItem(ACCESS_TOKEN_KEY, session.access_token);
    return session;
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  retry = true,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = accessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store",
  });

  if (response.status === 401 && retry && path !== "/auth/refresh") {
    const refreshed = await refreshSession();
    if (refreshed) return request<T>(path, init, false);
  }
  if (!response.ok) {
    let detail = response.statusText || "Request failed";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
      else if (Array.isArray(body.detail)) {
        detail = body.detail
          .map((item) =>
            item && typeof item === "object" && "message" in item
              ? String(item.message)
              : String(item),
          )
          .join("; ");
      }
    } catch {
      // Keep the HTTP status when the server does not return JSON.
    }
    throw new Error(detail);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const json = (value: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(value),
});

export const api = {
  refreshSession,
  providers: () => request<AuthProviders>("/auth/providers", {}, false),
  signUp: async (body: { name: string; email: string; password: string }) =>
    storeSession(await request<SessionTokenResponse>("/auth/signup", json(body), false)),
  signIn: async (body: { email: string; password: string }) =>
    storeSession(await request<SessionTokenResponse>("/auth/login", json(body), false)),
  devSignIn: async (email: string) =>
    storeSession(await request<SessionTokenResponse>("/auth/dev-login", json({ email }), false)),
  me: () => request<CurrentUser>("/auth/me"),
  logoutAll: () => request<{ revoked_sessions: number }>("/auth/logout-all", json({})),
  logout: async () => {
    try {
      await request<void>("/auth/logout", json({}));
    } finally {
      clearSession();
    }
  },
  connections: () =>
    request<{ items: Connection[] }>("/connections"),
  authorizeConnection: (
    provider: ConnectionProvider,
    redirectTo = "/onboarding",
  ) =>
    request<{ authorize_url: string }>(
      `/connections/${provider}/authorize?redirect_to=${encodeURIComponent(redirectTo)}`,
    ),
  deleteConnection: (provider: ConnectionProvider) =>
    request<void>(`/connections/${provider}`, { method: "DELETE" }),
  repositories: (provider: RepositoryProvider) =>
    request<RepositoryListing>(`/connections/${provider}/repositories`),
  branches: (provider: RepositoryProvider, repositoryUrl: string) =>
    request<{ items: string[]; default_branch: string | null }>(
      `/connections/${provider}/branches?repository_url=${encodeURIComponent(repositoryUrl)}`,
    ),
  projects: () => request<{ items: Project[] }>("/list-onboarded-projects"),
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
  connectTicketSystem: (body: {
    project_id: string;
    provider: TicketProvider;
    project_key: string;
    jira_site?: string;
    azure_organization?: string;
  }) =>
    request<{
      project_id: string;
      provider: TicketProvider;
      site_url: string;
      project_key: string;
      remote_project_name: string;
      acceptance_criteria_field: string | null;
    }>("/project-ticket-integration", json(body)),
  channels: () =>
    request<{ items: NotificationChannel[] }>("/notification-channels"),
  createChannel: (body: {
    kind: ChannelKind;
    name: string;
    target: string;
    project_id?: string | null;
    events?: string[];
  }) =>
    request<NotificationChannel>("/notification-channels", json(body)),
  testChannel: (id: string) =>
    request<{ sent: boolean }>(`/notification-channels/${id}/test`, json({})),
  deleteChannel: (id: string) =>
    request<void>(`/notification-channels/${id}`, { method: "DELETE" }),
  chatSessions: () =>
    request<{ items: ChatSession[] }>("/chat/sessions"),
  createChatSession: () =>
    request<{ session: ChatSession; messages: ChatMessage[] }>(
      "/chat/sessions",
      json({}),
    ),
  chatMessages: (id: string) =>
    request<{ items: ChatMessage[] }>(
      `/chat/sessions/${id}/messages?after_id=0`,
    ),
  sendChatMessage: (id: string, content: string) =>
    request<{ items: ChatMessage[] }>(
      `/chat/sessions/${id}/messages`,
      json({ content }),
    ),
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
    const path = `/chat/sessions/${sessionId}/stream?after_message=${afterMessage}&after_event=${afterEvent}`;
    const makeRequest = (token: string | null) => {
      const headers = new Headers({ Accept: "text/event-stream" });
      if (token) headers.set("Authorization", `Bearer ${token}`);
      return fetch(`${API_URL}${path}`, {
        headers,
        credentials: "include",
        cache: "no-store",
        signal,
      });
    };

    let response = await makeRequest(accessToken());
    if (response.status === 401) {
      const session = await refreshSession();
      if (session) response = await makeRequest(session.access_token);
    }
    if (!response.ok || !response.body) {
      throw new Error(`Chat stream failed (${response.status})`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const consume = (frame: string) => {
      let eventType = "message";
      const data: string[] = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith("event:")) eventType = line.slice(6).trim();
        if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (!data.length) return;
      try {
        const value = JSON.parse(data.join("\n")) as ChatMessage | ChatProgress;
        if (eventType === "message") handlers.onMessage(value as ChatMessage);
        else if (eventType === "progress") handlers.onProgress(value as ChatProgress);
      } catch {
        // Ignore malformed event frames and continue reading the stream.
      }
    };

    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) consume(frame);
    }
    await reader.cancel().catch(() => undefined);
  },
  runs: () => request<{ items: Run[] }>("/runs?limit=100"),
  run: (id: string) => request<Run>(`/runs/${id}`),
  runEvents: (id: string, afterId = 0) =>
    request<{ items: ChatProgress[] }>(
      `/runs/${id}/events?after_id=${afterId}`,
    ),
  cancelRun: (id: string) =>
    request<Run>(`/runs/${id}/cancel`, json({})),
  raisePullRequest: (id: string) =>
    request<{ pr_url: string; pr_number: number | null; already_raised: boolean }>(
      `/runs/${id}/pull-request`,
      json({}),
    ),
};

export function googleLoginUrl(redirectTo: string): string {
  return `${API_URL}/auth/google/login?redirect_to=${encodeURIComponent(redirectTo)}`;
}

export function githubLoginUrl(redirectTo: string): string {
  return `${API_URL}/auth/github/login?redirect_to=${encodeURIComponent(redirectTo)}`;
}
