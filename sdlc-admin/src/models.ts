export const userRoles = ["org_admin", "project_admin", "developer", "viewer"] as const;
export type UserRole = (typeof userRoles)[number];

export interface AuthenticatedUser {
  id: string;
  org_id: string;
  email: string;
  name: string | null;
  role: UserRole;
  session_id: string;
}

/** Roles allowed to onboard projects, connect ticket systems and manage notification channels. */
export const adminRoles: readonly UserRole[] = ["org_admin", "project_admin"];
/** Roles allowed to chat with the agent, request fixes and raise pull requests. */
export const developerRoles: readonly UserRole[] = ["org_admin", "project_admin", "developer"];
