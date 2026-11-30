import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { settings } from "../config.js";
import { badRequest } from "../errors.js";

/** Server names become tool-name prefixes (`<name>__<tool>`), so they are kept short and URL/tool safe. */
export const SERVER_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;
const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
/** Headers the MCP transport sets itself or that would break the HTTP exchange. */
const RESERVED_HEADERS = new Set([
  "host", "content-length", "content-type", "accept", "connection", "transfer-encoding", "upgrade", "te", "trailer",
  "keep-alive", "proxy-authorization", "cookie", "mcp-session-id", "mcp-protocol-version", "last-event-id",
]);
const MAX_HEADERS = 20;
const MAX_HEADER_VALUE = 4000;

export type Environment = typeof settings.ENVIRONMENT;
export type Resolver = (hostname: string) => Promise<string[]>;

const blocked = new BlockList();
for (const [network, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10]] as const) {
  blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) blocked.addSubnet(network, prefix, "ipv6");

/** True for loopback, private, link-local (incl. cloud metadata 169.254.169.254) and unique-local addresses. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").split("%")[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivateAddress(mapped[1]);
  const family = isIP(ip);
  if (!family) return true;
  return blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

const isLocalhost = (hostname: string) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname.toLowerCase());

export function checkServerName(name: string): string {
  if (!SERVER_NAME_PATTERN.test(name)) {
    throw badRequest("Name must be 2-40 characters: lowercase letters, digits and hyphens, starting with a letter or digit");
  }
  return name;
}

export function checkHeaders(headers: Record<string, string>): Record<string, string> {
  const entries = Object.entries(headers);
  if (entries.length > MAX_HEADERS) throw badRequest(`At most ${MAX_HEADERS} headers are allowed`);
  const seen = new Set<string>();
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (!HEADER_NAME_PATTERN.test(name)) throw badRequest(`Invalid header name "${name}"`);
    if (RESERVED_HEADERS.has(lower)) throw badRequest(`Header "${name}" cannot be set`);
    if (seen.has(lower)) throw badRequest(`Header "${name}" is listed twice`);
    seen.add(lower);
    if (typeof value !== "string" || value.length > MAX_HEADER_VALUE || /[\r\n\0]/.test(value)) {
      throw badRequest(`Invalid value for header "${name}"`);
    }
  }
  return headers;
}

const systemResolver: Resolver = async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((item) => item.address);

/**
 * Validates an MCP server URL and limits SSRF: https only (http just for localhost in development), and outside
 * development the host must not resolve to a loopback, private, link-local or metadata address.
 */
export async function checkServerUrl(raw: string, environment: Environment = settings.ENVIRONMENT, resolve: Resolver = systemResolver): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest("URL is not valid");
  }
  const development = environment === "development";
  if (url.username || url.password) throw badRequest("Put credentials in headers, not in the URL");
  if (url.protocol === "http:") {
    if (!(development && isLocalhost(url.hostname))) throw badRequest("URL must use https (http is allowed only for localhost in development)");
  } else if (url.protocol !== "https:") {
    throw badRequest("URL must use https");
  }
  if (development) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await resolve(host);
  } catch {
    throw badRequest(`Could not resolve ${host}`);
  }
  if (!addresses.length || addresses.some(isPrivateAddress)) {
    throw badRequest(`${host} resolves to a private or internal address, which is not allowed`);
  }
  return url;
}
