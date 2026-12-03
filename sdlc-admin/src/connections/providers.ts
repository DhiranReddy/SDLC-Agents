import { settings } from "../config.js";
import { AppError, notConfigured } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";

export const connectionProviders = ["github", "azure_devops", "atlassian"] as const;
export type ConnectionProvider = (typeof connectionProviders)[number];

export interface TokenSet {
  access_token: string;
  refresh_token: string | null;
  expires_at: Date | null;
  scope: string | null;
}

export interface AccountProfile {
  account_id: string;
  account_name: string | null;
  metadata: Record<string, unknown>;
}

interface ProviderDefinition {
  label: string;
  authorizeUrl: () => string;
  tokenUrl: () => string;
  scope: string;
  extraAuthorizeParams?: Record<string, string>;
  pkce: boolean;
  /** Atlassian expects JSON token requests; the others use form encoding. */
  jsonTokenRequest: boolean;
  credentials: () => { clientId?: string; clientSecret?: string; setting: string };
  profile: (accessToken: string, fetchImpl?: FetchLike) => Promise<AccountProfile>;
}

// Azure DevOps resource id in Microsoft Entra ID; the delegated scope covers Repos and Boards.
const AZURE_DEVOPS_SCOPE = "499b84ac-1321-427f-aa17-267ca6975798/user_impersonation";
const azureAuthority = () => `https://login.microsoftonline.com/${encodeURIComponent(settings.AZURE_DEVOPS_OAUTH_TENANT_ID)}/oauth2/v2.0`;

export const GITHUB_SCOPE = "repo read:user user:email read:org";

/** Where the user can grant this OAuth app access to organization repositories. */
export function githubManageAccessUrl(): string | null {
  return settings.GITHUB_OAUTH_CLIENT_ID
    ? `https://github.com/settings/connections/applications/${encodeURIComponent(settings.GITHUB_OAUTH_CLIENT_ID)}`
    : null;
}

export function isProviderConfigured(provider: ConnectionProvider): boolean {
  const { clientId, clientSecret } = definitions[provider].credentials();
  return Boolean(clientId && clientSecret);
}

const definitions: Record<ConnectionProvider, ProviderDefinition> = {
  github: {
    label: "GitHub",
    authorizeUrl: () => "https://github.com/login/oauth/authorize",
    tokenUrl: () => "https://github.com/login/oauth/access_token",
    scope: GITHUB_SCOPE,
    extraAuthorizeParams: { allow_signup: "false" },
    pkce: true,
    jsonTokenRequest: false,
    credentials: () => ({
      clientId: settings.GITHUB_OAUTH_CLIENT_ID,
      clientSecret: settings.GITHUB_OAUTH_CLIENT_SECRET,
      setting: "github_oauth.client_id / github_oauth.client_secret",
    }),
    profile: async (token, fetchImpl) => {
      const user = await requestJson<{ id: number; login: string }>("GitHub", "read the signed-in account",
        "https://api.github.com/user", { headers: { Authorization: `Bearer ${token}` }, fetchImpl });
      return { account_id: String(user.id), account_name: user.login, metadata: {} };
    },
  },
  azure_devops: {
    label: "Azure DevOps",
    authorizeUrl: () => `${azureAuthority()}/authorize`,
    tokenUrl: () => `${azureAuthority()}/token`,
    scope: `${AZURE_DEVOPS_SCOPE} offline_access openid profile email`,
    extraAuthorizeParams: { response_mode: "query", prompt: "select_account" },
    pkce: true,
    jsonTokenRequest: false,
    credentials: () => ({
      clientId: settings.AZURE_DEVOPS_OAUTH_CLIENT_ID,
      clientSecret: settings.AZURE_DEVOPS_OAUTH_CLIENT_SECRET,
      setting: "azure_devops_oauth.client_id / azure_devops_oauth.client_secret",
    }),
    profile: async (token, fetchImpl) => {
      const headers = { Authorization: `Bearer ${token}` };
      const me = await requestJson<{ id: string; displayName?: string; emailAddress?: string }>("Azure DevOps",
        "read the signed-in profile", "https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1",
        { headers, fetchImpl });
      const accounts = await requestJson<{ value?: Array<{ accountName: string }> }>("Azure DevOps", "list organizations",
        `https://app.vssps.visualstudio.com/_apis/accounts?memberId=${encodeURIComponent(me.id)}&api-version=7.1`,
        { headers, fetchImpl });
      return {
        account_id: me.id,
        account_name: me.emailAddress ?? me.displayName ?? null,
        metadata: { organizations: (accounts.value ?? []).map((account) => account.accountName) },
      };
    },
  },
  atlassian: {
    label: "Atlassian",
    authorizeUrl: () => "https://auth.atlassian.com/authorize",
    tokenUrl: () => "https://auth.atlassian.com/oauth/token",
    // read:me is the User identity API scope that https://api.atlassian.com/me requires.
    scope: "read:jira-work write:jira-work read:jira-user read:me offline_access",
    extraAuthorizeParams: { audience: "api.atlassian.com", prompt: "consent" },
    pkce: false,
    jsonTokenRequest: true,
    credentials: () => ({
      clientId: settings.ATLASSIAN_OAUTH_CLIENT_ID,
      clientSecret: settings.ATLASSIAN_OAUTH_CLIENT_SECRET,
      setting: "atlassian_oauth.client_id / atlassian_oauth.client_secret",
    }),
    profile: async (token, fetchImpl) => {
      const headers = { Authorization: `Bearer ${token}` };
      const me = await requestJson<{ account_id: string; email?: string; name?: string }>("Atlassian",
        "read the signed-in account", "https://api.atlassian.com/me", { headers, fetchImpl });
      const sites = await requestJson<Array<{ id: string; url: string; name: string; scopes?: string[] }>>("Atlassian",
        "list Jira sites", "https://api.atlassian.com/oauth/token/accessible-resources", { headers, fetchImpl });
      return {
        account_id: me.account_id,
        account_name: me.email ?? me.name ?? null,
        metadata: { sites: sites.map(({ id, url, name }) => ({ cloud_id: id, url, name })) },
      };
    },
  },
};

export function providerLabel(provider: ConnectionProvider): string {
  return definitions[provider].label;
}

export const connectionRedirectUri = (provider: ConnectionProvider) =>
  `${settings.APP_PUBLIC_URL}/connections/${provider}/callback`;

function clientCredentials(provider: ConnectionProvider) {
  const { clientId, clientSecret, setting } = definitions[provider].credentials();
  if (!clientId || !clientSecret) throw notConfigured(setting);
  return { clientId, clientSecret };
}

export function buildAuthorizeUrl(provider: ConnectionProvider, state: string, codeChallenge: string): string {
  const definition = definitions[provider];
  const { clientId } = clientCredentials(provider);
  const url = new URL(definition.authorizeUrl());
  const params: Record<string, string> = {
    client_id: clientId,
    redirect_uri: connectionRedirectUri(provider),
    response_type: "code",
    scope: definition.scope,
    state,
    ...definition.extraAuthorizeParams,
  };
  if (definition.pkce) Object.assign(params, { code_challenge: codeChallenge, code_challenge_method: "S256" });
  url.search = new URLSearchParams(params).toString();
  return url.toString();
}

async function tokenRequest(provider: ConnectionProvider, body: Record<string, string>, fetchImpl?: FetchLike): Promise<TokenSet> {
  const definition = definitions[provider];
  const { clientId, clientSecret } = clientCredentials(provider);
  const payload = { ...body, client_id: clientId, client_secret: clientSecret };
  const response = await requestJson<{
    access_token?: string;
    refresh_token?: string;
    expires_in?: number | string;
    scope?: string;
    error?: string;
    error_description?: string;
  }>(definition.label, "exchange the authorization code", definition.tokenUrl(), {
    ...(definition.jsonTokenRequest ? { json: payload } : { form: payload }),
    fetchImpl,
  });
  // GitHub reports OAuth errors with HTTP 200 and an `error` field.
  if (response.error || !response.access_token) {
    throw new AppError(400, `${definition.label} OAuth failed: ${response.error_description ?? response.error ?? "no access token returned"}`);
  }
  const expiresIn = Number(response.expires_in);
  return {
    access_token: response.access_token,
    refresh_token: response.refresh_token ?? null,
    expires_at: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000) : null,
    scope: response.scope ?? null,
  };
}

export function exchangeCode(provider: ConnectionProvider, code: string, codeVerifier: string, fetchImpl?: FetchLike, redirectUri = connectionRedirectUri(provider)) {
  const body: Record<string, string> = {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  };
  if (definitions[provider].pkce) body.code_verifier = codeVerifier;
  return tokenRequest(provider, body, fetchImpl);
}

export function refreshTokens(provider: ConnectionProvider, refreshToken: string, fetchImpl?: FetchLike) {
  const body: Record<string, string> = { grant_type: "refresh_token", refresh_token: refreshToken };
  if (provider === "azure_devops") body.scope = definitions.azure_devops.scope;
  return tokenRequest(provider, body, fetchImpl);
}

export function fetchProfile(provider: ConnectionProvider, accessToken: string, fetchImpl?: FetchLike) {
  return definitions[provider].profile(accessToken, fetchImpl);
}
