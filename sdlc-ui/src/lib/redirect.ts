const BASE = "http://sdlc.invalid";

export function signedInDestination(requested: string | null | undefined, isNewUser: boolean): string {
  const destination = safeRedirectPath(requested) ?? "/chat";
  if (isNewUser && new URL(destination, BASE).pathname !== "/invite") return "/onboarding";
  return destination === "/" ? "/chat" : destination;
}

/**
 * Returns `value` only when it is a same-origin relative path ("/chat?x=1"), otherwise null.
 * Rejects protocol-relative ("//evil.com"), backslash and control-character tricks and absolute URLs.
 */
export function safeRedirectPath(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return null;
  // Browsers strip tabs/newlines and treat "\" like "/", so "/\t/evil.com" or "/\evil.com" can escape.
  if (value.includes("\\") || [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) return null;
  try {
    const url = new URL(value, BASE);
    if (url.origin !== BASE) return null;
    // Sending someone back to the sign-in pages after signing in would loop.
    if (url.pathname === "/login" || url.pathname.startsWith("/auth/")) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}
