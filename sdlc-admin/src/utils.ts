const slugStrip = /[^a-z0-9]+/g;
const templateVar = /\{\{\s*(\w+)\s*\}\}/g;
// eslint-disable-next-line no-control-regex -- control characters are invalid in git ref names
const unsafeBranch = /(^-)|(\.\.)|(@\{)|([\x00-\x20~^:?*[\]\\])|(\.lock$)|(\/$)/;

export function slugify(text: string, maxLength = 48): string {
  const slug = text
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(slugStrip, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return slug || "change";
}

export function renderBranchName(template: string, variables: Record<string, string>): string {
  const rendered = template.replace(templateVar, (_, name: string) => variables[name] ?? "");
  return rendered
    .split("/")
    .map((part) => part.replace(/-{2,}/g, "-").replace(/^-+|-+$/g, ""))
    .filter(Boolean)
    .join("/");
}

export function isSafeBranchName(name: string): boolean {
  return Boolean(name) && name.length <= 255 && !unsafeBranch.test(name);
}

export function shortId(value: string, length = 8): string {
  return value.replaceAll("-", "").slice(0, length);
}

export function asIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** Converts a glob ("**" any depth, "*" within a segment, "?" one char) to a full-path regular expression. */
export function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      pattern += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") {
      pattern += "[^/]*";
    } else if (char === "?") {
      pattern += "[^/]";
    } else {
      pattern += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${pattern}$`);
}

export function matchesAny(filePath: string, globs: string[]): string | null {
  return globs.find((glob) => globToRegExp(glob).test(filePath)) ?? null;
}

/** Feature branch for a fix: <bug prefix>/<ticket> for bugs, <feature prefix>/<ticket> otherwise, e.g. bugfix/SCRUM-2. */
export function fixBranchName(
  ticketId: string,
  ticketType: string | null,
  suffix?: number,
  prefixes: { bug: string; feature: string } = { bug: "bugfix", feature: "feature" },
): string {
  const ticket = ticketId.replace(/[^A-Za-z0-9_-]/g, "") || "ticket";
  const prefix = /bug|defect|incident|issue/i.test(ticketType ?? "") ? prefixes.bug : prefixes.feature;
  return `${prefix}/${ticket}${suffix && suffix > 1 ? `-${suffix}` : ""}`;
}

/** Short commit subject: the agent's few-word title, else the first five words of the ticket title. */
export function commitSubject(ticketId: string, shortTitle: string | undefined, ticketTitle: string): string {
  const words = (shortTitle?.trim() || ticketTitle.replace(/["'`]/g, "").trim()).split(/\s+/).filter(Boolean);
  const title = (shortTitle?.trim() ? words : words.slice(0, 5)).join(" ");
  return `${ticketId}: ${title}`.slice(0, 72);
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…[truncated ${text.length - max} characters]`;
}

export function tail(text: string, max: number): string {
  return text.length <= max ? text : `…[${text.length - max} earlier characters omitted]\n${text.slice(-max)}`;
}
