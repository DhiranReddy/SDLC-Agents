const slugStrip = /[^a-z0-9]+/g;
const templateVar = /\{\{\s*(\w+)\s*\}\}/g;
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
