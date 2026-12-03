export const providers = ["github", "azure_devops"] as const;
export type Provider = (typeof providers)[number];

export interface RepositoryRef {
  provider: Provider;
  /** Canonical HTTPS URL without credentials. */
  url: string;
  host: string;
  /** GitHub owner, or Azure DevOps organization. */
  owner: string;
  /** Azure DevOps project; null for GitHub. */
  azure_project: string | null;
  name: string;
}

export function pullRequestCreateUrl(ref: RepositoryRef, base: string, branch: string): string {
  const url = new URL(ref.provider === "github"
    ? `${ref.url}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}`
    : `${ref.url}/pullrequestcreate`);
  if (ref.provider === "github") url.searchParams.set("expand", "1");
  else {
    url.searchParams.set("sourceRef", branch);
    url.searchParams.set("targetRef", base);
  }
  return url.toString();
}

export class ScmError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

const githubName = /^[A-Za-z0-9_.-]{1,100}$/;

function segmentsOf(url: URL): string[] {
  try {
    return url.pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
  } catch {
    throw new ScmError("repository_url contains invalid percent-encoding");
  }
}

export function parseRepositoryUrl(provider: Provider, raw: string): RepositoryRef {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ScmError("repository_url is not a valid URL");
  }
  if (url.protocol !== "https:") throw new ScmError("repository_url must use https");
  if (url.password) throw new ScmError("repository_url must not contain credentials; send the token in pat_token");
  const host = url.hostname.toLowerCase();
  const segments = segmentsOf(url);

  if (provider === "github") {
    if (host !== "github.com" && host !== "www.github.com") {
      throw new ScmError("GitHub repositories must be on github.com");
    }
    if (segments.length !== 2) throw new ScmError("expected https://github.com/<owner>/<repository>");
    const owner = segments[0];
    const name = segments[1].replace(/\.git$/i, "");
    if (!githubName.test(owner) || !githubName.test(name)) {
      throw new ScmError("GitHub owner or repository name contains unsupported characters");
    }
    return { provider, url: `https://github.com/${owner}/${name}`, host: "github.com", owner, azure_project: null, name };
  }

  let organization: string | undefined;
  let rest: string[];
  if (host === "dev.azure.com") {
    [organization, ...rest] = segments;
  } else if (host.endsWith(".visualstudio.com")) {
    organization = host.slice(0, -".visualstudio.com".length);
    rest = segments[0]?.toLowerCase() === "defaultcollection" ? segments.slice(1) : segments;
  } else {
    throw new ScmError("Azure DevOps repositories must be on dev.azure.com or <organization>.visualstudio.com");
  }
  if (!organization || rest.length !== 3 || rest[1] !== "_git") {
    throw new ScmError("expected https://dev.azure.com/<organization>/<project>/_git/<repository>");
  }
  const [project, , name] = rest;
  const encode = encodeURIComponent;
  return {
    provider,
    url: `https://dev.azure.com/${encode(organization)}/${encode(project)}/_git/${encode(name)}`,
    host: "dev.azure.com",
    owner: organization,
    azure_project: project,
    name,
  };
}
