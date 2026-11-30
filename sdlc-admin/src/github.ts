import { createHmac, timingSafeEqual } from "node:crypto";
import { createPrivateKey } from "node:crypto";
import { SignJWT } from "jose";
import type { Settings } from "./config.js";

const API_ROOT = "https://api.github.com";
const JWT_TTL_SECONDS = 540;
const JWT_BACKDATE_SECONDS = 60;
const TOKEN_REFRESH_MARGIN_SECONDS = 300;

export class GitHubError extends Error {}

interface InstallationToken {
  token: string;
  expiresAt: number;
}

export function normalizePrivateKey(raw: string): string {
  let key = raw.trim().replace(/^["']|["']$/g, "");
  if (key.includes("\\n") && !key.includes("\n")) key = key.replaceAll("\\n", "\n");
  return key;
}

export function verifyWebhookSignature(secret: string, body: Buffer, header?: string): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/i.test(header)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const supplied = Buffer.from(header.slice("sha256=".length), "hex");
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

export function cloneUrl(owner: string, repository: string, token: string): string {
  return `https://x-access-token:${token}@github.com/${owner}/${repository}.git`;
}

export class GitHubApp {
  private readonly appId: string;
  private readonly privateKey: string;
  private readonly tokens = new Map<number, InstallationToken>();

  constructor(settings: Settings) {
    if (!settings.GITHUB_APP_ID || !settings.GITHUB_APP_PRIVATE_KEY) {
      throw new GitHubError("GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY are not configured");
    }
    this.appId = settings.GITHUB_APP_ID;
    this.privateKey = normalizePrivateKey(settings.GITHUB_APP_PRIVATE_KEY);
  }

  private async appJwt(): Promise<string> {
    const key = createPrivateKey(this.privateKey);
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt(now - JWT_BACKDATE_SECONDS)
      .setExpirationTime(now + JWT_TTL_SECONDS)
      .setIssuer(this.appId)
      .sign(key);
  }

  private async request<T>(
    method: string,
    endpoint: string,
    token: string,
    options: { params?: Record<string, string | number>; body?: unknown } = {},
  ): Promise<T> {
    const url = new URL(endpoint, API_ROOT);
    for (const [key, value] of Object.entries(options.params ?? {})) {
      url.searchParams.set(key, String(value));
    }
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new GitHubError(`${method} ${endpoint} failed with ${response.status}`);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  }

  private async installationToken(installationId: number): Promise<string> {
    const cached = this.tokens.get(installationId);
    if (cached && Date.now() / 1000 < cached.expiresAt - TOKEN_REFRESH_MARGIN_SECONDS) return cached.token;
    const jwt = await this.appJwt();
    const response = await this.request<{ token: string; expires_at: string }>(
      "POST",
      `/app/installations/${installationId}/access_tokens`,
      jwt,
    );
    this.tokens.set(installationId, {
      token: response.token,
      expiresAt: Date.parse(response.expires_at) / 1000,
    });
    return response.token;
  }

  async getInstallation(installationId: number): Promise<Record<string, unknown>> {
    return this.request("GET", `/app/installations/${installationId}`, await this.appJwt());
  }

  async listRepositories(installationId: number): Promise<Record<string, unknown>[]> {
    const token = await this.installationToken(installationId);
    const repositories: Record<string, unknown>[] = [];
    for (let page = 1; ; page++) {
      const response = await this.request<{ repositories: Record<string, unknown>[] }>(
        "GET",
        "/installation/repositories",
        token,
        { params: { per_page: 100, page } },
      );
      repositories.push(...response.repositories);
      if (response.repositories.length < 100) return repositories;
    }
  }

  async createPullRequest(
    installationId: number,
    owner: string,
    repository: string,
    body: { title: string; head: string; base: string; body: string },
  ): Promise<Record<string, unknown>> {
    const token = await this.installationToken(installationId);
    return this.request("POST", `/repos/${owner}/${repository}/pulls`, token, { body });
  }
}
