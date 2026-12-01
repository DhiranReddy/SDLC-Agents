export function formatStatus(status: string): string {
  return status.replaceAll("_", " ");
}

export function relativeTime(value: string | null, now = Date.now()): string {
  if (!value) return "";
  const seconds = Math.round((now - new Date(value).getTime()) / 1000);
  if (!Number.isFinite(seconds)) return "";
  const units: Array<[number, string]> = [[31_536_000, "year"], [2_592_000, "month"], [604_800, "week"], [86_400, "day"], [3_600, "hour"], [60, "minute"]];
  for (const [size, unit] of units) {
    const amount = Math.floor(seconds / size);
    if (amount >= 1) return `${amount} ${unit}${amount === 1 ? "" : "s"} ago`;
  }
  return "just now";
}

export const providerName: Record<string, string> = {
  github: "GitHub",
  azure_devops: "Azure DevOps",
  atlassian: "Atlassian",
  jira: "Jira",
  azure_boards: "Azure Boards",
};

/** Compact age such as "now", "5m", "3h", "4d", "2w". */
export function shortAge(value: string | null, now = Date.now()): string {
  if (!value) return "";
  const minutes = Math.max(0, Math.round((now - new Date(value).getTime()) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 10_080) return `${Math.floor(minutes / 1440)}d ago`;
  return `${Math.floor(minutes / 10_080)}w ago`;
}

/** Minutes as "45m", "2h 5m", "3h" or "2d 4h"; null/negative/NaN become "—". */
export function formatMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes < 0) return "—";
  const total = Math.round(minutes);
  if (total < 60) return `${total}m`;
  if (total < 1440) {
    const rest = total % 60;
    return rest ? `${Math.floor(total / 60)}h ${rest}m` : `${total / 60}h`;
  }
  const hours = Math.floor((total % 1440) / 60);
  return hours ? `${Math.floor(total / 1440)}d ${hours}h` : `${Math.floor(total / 1440)}d`;
}
