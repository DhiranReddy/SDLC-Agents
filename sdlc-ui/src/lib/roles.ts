import type { Role } from "./api";

/** The three team roles, highest level first. */
export const roles: Array<{ id: Role; label: string; level: number; description: string }> = [
  { id: "super_admin", label: "Super admin", level: 1, description: "Everything: manages the team, onboards projects and integrations, pushes branches and raises or closes pull requests." },
  { id: "developer", label: "Solution developer", level: 2, description: "Starts fixes and pushes feature branches, including fixes a contributor prepared. Can't raise pull requests." },
  { id: "contributor", label: "Contributor", level: 3, description: "Reads tickets, chats and starts fixes; fixes are saved for a Solution developer or Super admin to push." },
];

/** "developer" -> "Solution developer"; unknown values are made readable. */
export const roleLabel = (role: string) => roles.find((item) => item.id === role)?.label ?? role.replaceAll("_", " ");
