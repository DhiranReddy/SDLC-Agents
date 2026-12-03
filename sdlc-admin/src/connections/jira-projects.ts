import { z } from "zod";
import { AppError } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import type { AuthenticatedUser } from "../models.js";
import { getAccessToken, getUserConnection } from "./service.js";

const sitesSchema = z.array(z.object({ cloud_id: z.string().min(1), url: z.string().url(), name: z.string() }));
const pageSchema = z.object({
  startAt: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  isLast: z.boolean().optional(),
  values: z.array(z.object({ id: z.string(), key: z.string().min(1), name: z.string() })),
});

export interface JiraProjectOption {
  id: string;
  key: string;
  name: string;
  cloud_id: string;
  site_url: string;
  site_name: string;
}

export async function listAccessibleJiraProjects(user: AuthenticatedUser, fetchImpl?: FetchLike): Promise<{ items: JiraProjectOption[] }> {
  const connection = await getUserConnection(user.id, "atlassian");
  const sites = sitesSchema.safeParse(connection.metadata.sites);
  if (!sites.success || !sites.data.length) {
    throw new AppError(412, "Your Atlassian connection has no accessible Jira sites; reconnect Atlassian and grant access to your Jira site");
  }
  const { token } = await getAccessToken(connection.id, fetchImpl);
  const items = new Map<string, JiraProjectOption>();
  for (const site of sites.data) {
    let startAt = 0;
    for (;;) {
      const response = await requestJson<unknown>("Jira", `list projects on ${site.name}`,
        `https://api.atlassian.com/ex/jira/${encodeURIComponent(site.cloud_id)}/rest/api/3/project/search?startAt=${startAt}&maxResults=100&orderBy=name&status=live`,
        { headers: { Authorization: `Bearer ${token}` }, fetchImpl });
      const page = pageSchema.safeParse(response);
      if (!page.success || page.data.startAt !== startAt) {
        throw new AppError(502, "Jira returned an invalid project listing");
      }
      for (const project of page.data.values) {
        items.set(`${site.cloud_id}:${project.id}`, {
          ...project, cloud_id: site.cloud_id, site_url: site.url, site_name: site.name,
        });
      }
      startAt += page.data.values.length;
      if (page.data.isLast || startAt >= page.data.total) break;
      if (!page.data.values.length) throw new AppError(502, "Jira project pagination did not advance");
    }
  }
  return { items: [...items.values()].sort((a, b) => a.name.localeCompare(b.name) || a.site_url.localeCompare(b.site_url)) };
}
