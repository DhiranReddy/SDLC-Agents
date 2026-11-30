import type { FastifyInstance } from "fastify";

type Environment = "development" | "staging" | "production";

const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Headers for every API response. JSON needs no CSP sources; the Swagger UI (non-production only) keeps its own scripts. */
export function securityHeaders(url: string, environment: Environment): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
  if (!/^\/docs(\/|$|\?)/.test(url)) headers["Content-Security-Policy"] = API_CSP;
  if (environment !== "development") headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  return headers;
}

/**
 * Set in onRequest so the headers are already on the reply for routes that hijack it (Server-Sent Events forward
 * reply.getHeaders()); onSend re-applies them in case an error path dropped them.
 */
export function registerSecurityHeaders(app: FastifyInstance, environment: Environment): void {
  app.addHook("onRequest", async (request, reply) => {
    reply.headers(securityHeaders(request.url, environment));
  });
  app.addHook("onSend", async (request, reply, payload) => {
    for (const [name, value] of Object.entries(securityHeaders(request.url, environment))) {
      if (!reply.hasHeader(name)) reply.header(name, value);
    }
    return payload;
  });
}

/** Production refuses to start with a missing, wildcard or non-https CORS allowlist. */
export function corsProblems(environment: Environment, configured: string | undefined, origins: string[]): string[] {
  if (environment !== "production") return [];
  if (!configured?.trim() || !origins.length) return ["cors.origins must list the UI origin(s) explicitly in production (e.g. https://app.example.com)"];
  const wildcard = origins.filter((origin) => origin.includes("*") || origin === "null");
  if (wildcard.length) return [`cors.origins must not contain wildcards or "null" in production: ${wildcard.join(", ")}`];
  const insecure = origins.filter((origin) => !origin.startsWith("https://"));
  return insecure.length ? [`cors.origins must use https in production: ${insecure.join(", ")}`] : [];
}
