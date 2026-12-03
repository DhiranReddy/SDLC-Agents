import { json, request, type Role, type TeamSummary } from "./api";

export type { Role, TeamSummary } from "./api";
export { roleLabel, roles } from "./roles";

export interface Member {
  id: string;
  name: string | null;
  email: string;
  role: Role;
  picture_url: string | null;
  sign_in_methods: Array<"google" | "github" | "password">;
  last_login_at: string | null;
  is_active: boolean;
  created_at: string;
}

export interface Invite {
  id: string;
  email: string;
  role: Role;
  invited_by: { name: string | null; email: string } | null;
  expires_at: string;
  expired: boolean;
  created_at: string;
}

export interface InviteLookup {
  org_name: string;
  inviter: { name: string | null; email: string } | null;
  email: string;
  role: Role;
  expires_at: string;
  expired: boolean;
  status: "pending" | "accepted" | "revoked" | "declined";
}

export interface IncomingInvite extends Invite {
  org_id: string;
  org_name: string;
}

export interface AuditEntry {
  id: string;
  actor: string;
  actor_name: string | null;
  actor_picture_url: string | null;
  action: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface AuditPage {
  items: AuditEntry[];
  next_before: string | null;
  actions: string[];
}

export type CreatedInvite = Invite & { invite_url: string; emailed: boolean };
export type SetupInvite = Invite & { invite_url: string; delivery: "not_sent" | "emailed" | "share_link" };
export type CreatedTeam = TeamSummary & { invitations?: SetupInvite[] };

export const teamApi = {
  members: () => request<{ items: Member[] }>("/team/members"),
  updateMember: (id: string, body: { role?: Role; is_active?: boolean }) =>
    request<Member>(`/team/members/${id}`, { ...json(body), method: "PATCH" }),
  /** Removes the member from the current team only; their other teams are unaffected. */
  removeMember: (id: string) => request<void>(`/team/members/${id}`, { method: "DELETE" }),
  invites: () => request<{ items: Invite[] }>("/team/invites"),
  invite: (body: { email: string; role: Role }) => request<CreatedInvite>("/team/invites", json(body)),
  revokeInvite: (id: string) => request<void>(`/team/invites/${id}`, { method: "DELETE" }),
  lookupInvite: (token: string) =>
    request<InviteLookup>(`/team/invites/lookup?token=${encodeURIComponent(token)}`, {}, false),
  acceptInvite: (token: string) =>
    request<{ org_id: string; org_name: string; role: Role }>("/team/invites/accept", json({ token })),
  audit: (params: { limit?: number; before?: string | null; action?: string | null; actor?: string | null }) => {
    const query = new URLSearchParams();
    if (params.limit) query.set("limit", String(params.limit));
    if (params.before) query.set("before", params.before);
    if (params.action) query.set("action", params.action);
    if (params.actor) query.set("actor", params.actor);
    return request<AuditPage>(`/team/audit?${query}`);
  },
  teams: () => request<{ items: TeamSummary[] }>("/teams"),
  myInvites: () => request<{ items: IncomingInvite[] }>("/teams/invitations"),
  acceptMyInvite: (id: string) =>
    request<{ org_id: string; org_name: string; role: Role }>(`/teams/invitations/${id}/accept`, json({})),
  declineMyInvite: (id: string) => request<void>(`/teams/invitations/${id}/decline`, json({})),
  personalProjects: () => request<{ items: Array<{ id: string; name: string; repository_url: string }> }>("/teams/personal-projects"),
  enablePersonalProject: (project_id: string) => request<{ id: string; name: string }>("/teams/personal-projects/enable", json({ project_id })),
  /** Any account may create a team; it becomes the current one. */
  createTeam: (name: string, setup?: { request_id: string; invitations: Array<{ email: string; role: Role }> }) =>
    request<CreatedTeam>("/teams", json({ name, ...setup })),
  switchTeam: (teamId: string) => request<{ team_id: string; role: Role }>("/teams/switch", json({ team_id: teamId })),
  renameTeam: (name: string) => request<{ id: string; name: string }>("/team", { ...json({ name }), method: "PATCH" }),
  /** Deletes the current team; the caller is moved to another of their teams. */
  deleteTeam: (confirmName: string) =>
    request<{ deleted_team_id: string; current_team_id: string }>("/team", { ...json({ confirm_name: confirmName }), method: "DELETE" }),
};

const actionLabels: Record<string, string> = {
  "user.signup": "Created an account",
  "user.login": "Signed in",
  "user.logout_all": "Signed out of all devices",
  "user.link_identity": "Linked a sign-in method",
  "user.unverified_account_retired": "Retired an unverified account",
  "user.email_verified": "Verified their email",
  "user.password_reset": "Reset their password",
  "user.password_changed": "Changed their password",
  "user.password_set": "Set a password",
  "chat.plan_approved": "Approved a fix plan",
  "chat.plan_rejected": "Rejected a fix plan",
  "team.member_role_change": "Changed a member's role",
  "team.member_deactivate": "Deactivated a member",
  "team.member_reactivate": "Reactivated a member",
  "team.member_remove": "Removed a member from the team",
  "team.invite_create": "Invited a member",
  "team.invite_revoke": "Revoked an invitation",
  "team.invite_accept": "Joined the team",
  "team.invite_decline": "Declined an invitation",
  "team.create": "Created a team",
  "team.rename": "Renamed the team",
  "team.delete": "Deleted a team",
  "team.switch": "Switched team",
  "usage.budget_update": "Changed the monthly token budget",
  "project.onboard": "Onboarded a project",
  "ticket.connect": "Connected a ticket system",
  "connection.connect": "Connected an account",
  "connection.disconnect": "Disconnected an account",
  "mcp_server.create": "Added an MCP server",
  "mcp_server.update": "Updated an MCP server",
  "mcp_server.delete": "Removed an MCP server",
  "notification_channel.create": "Added a notification channel",
  "notification_channel.delete": "Removed a notification channel",
  "run.start": "Started a fix run",
  "run.cancel": "Cancelled a fix run",
  "run.push_prepared": "Pushed a prepared fix",
  "run.pull_request": "Raised a pull request",
  "run.pull_request_close": "Closed a pull request",
};

/** "team.invite_create" -> "Invited a member"; unknown actions become "Team · invite create". */
export function actionLabel(action: string): string {
  if (actionLabels[action]) return actionLabels[action];
  const [area, ...rest] = action.split(".");
  const name = rest.join(" ").replaceAll("_", " ");
  const head = area.replaceAll("_", " ");
  return name ? `${head.charAt(0).toUpperCase()}${head.slice(1)} · ${name}` : head;
}

export const actionCategories: Array<{ id: string; label: string }> = [
  { id: "team", label: "Team" },
  { id: "user", label: "Sign-in & accounts" },
  { id: "project", label: "Projects" },
  { id: "ticket", label: "Ticket systems" },
  { id: "chat", label: "Chat" },
  { id: "run", label: "Fix runs" },
  { id: "connection", label: "Connections" },
  { id: "notification_channel", label: "Notifications" },
  { id: "usage", label: "Usage & budget" },
];
