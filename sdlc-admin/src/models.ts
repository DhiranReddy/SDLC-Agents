export const userRoles = ["super_admin", "developer", "contributor"] as const;
export type UserRole = (typeof userRoles)[number];

/** Display names: level 1 Super admin, level 2 Solution developer, level 3 Contributor. */
export const roleLabels: Record<UserRole, string> = {
  super_admin: "Super admin",
  developer: "Solution developer",
  contributor: "Contributor",
};

export interface AuthenticatedUser {
  id: string;
  /** The team (org) the user is currently working in. */
  org_id: string;
  email: string;
  name: string | null;
  /** The user's role in that team. */
  role: UserRole;
  session_id: string;
}

/** Manage the team, onboard projects, connect ticket systems, notification channels, MCP servers, budget, activity. */
export const adminRoles: readonly UserRole[] = ["super_admin"];
/** Chat with the agent, read tickets and start fixes (contributors' fixes are prepared, not pushed). */
export const memberRoles: readonly UserRole[] = ["super_admin", "developer", "contributor"];
/** Push feature branches, including fixes a contributor prepared. */
export const pushRoles: readonly UserRole[] = ["super_admin", "developer"];
/** Raise pull requests and close the ones SDLC Agent raised. */
export const pullRequestRoles: readonly UserRole[] = ["super_admin"];

export function hasRole(role: UserRole, allowed: readonly UserRole[]): boolean {
  return allowed.includes(role);
}
