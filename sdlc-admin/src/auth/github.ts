import { settings } from "../config.js";
import { buildAuthorizeUrl, exchangeCode, type AccountProfile, type TokenSet } from "../connections/providers.js";
import { AppError, notConfigured } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import type { OAuthIdentity } from "./identities.js";
import { consumeOAuthState, createOAuthState } from "./oauth-state.js";
import { pkceChallenge } from "./tokens.js";
import { safeRedirectPath } from "./google.js";

const LOGIN_PURPOSE = "login:github";

// GitHub accepts any redirect_uri under the OAuth app's callback URL, so registering the API's base URL
// (e.g. http://localhost:8000) covers both this sign-in callback and /connections/github/callback.
export const githubLoginRedirectUri = () => `${settings.APP_PUBLIC_URL}/auth/github/callback`;

export async function githubAuthorizeUrl(redirectTo?: string): Promise<string> {
  if (!settings.GITHUB_OAUTH_CLIENT_ID || !settings.GITHUB_OAUTH_CLIENT_SECRET) {
    throw notConfigured("github_oauth.client_id / github_oauth.client_secret");
  }
  const { state, code_verifier } = await createOAuthState({ purpose: LOGIN_PURPOSE, redirect_to: safeRedirectPath(redirectTo) });
  const url = new URL(buildAuthorizeUrl("github", state, pkceChallenge(code_verifier)));
  // The connection flow targets existing GitHub users only; sign-in may create a GitHub account too.
  url.searchParams.set("redirect_uri", githubLoginRedirectUri());
  url.searchParams.set("allow_signup", "true");
  return url.toString();
}

interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string | null;
}

interface GitHubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
}

/** Picks the primary verified address, else any verified one. */
export function pickVerifiedEmail(emails: GitHubEmail[]): string | null {
  const verified = emails.filter((item) => item.verified);
  return (verified.find((item) => item.primary) ?? verified[0])?.email.toLowerCase() ?? null;
}

export interface GitHubLogin {
  identity: OAuthIdentity;
  tokens: TokenSet;
  profile: AccountProfile;
  redirect_to: string;
}

export async function completeGitHubLogin(code: string | undefined, stateValue: string | undefined, fetchImpl?: FetchLike): Promise<GitHubLogin> {
  const state = await consumeOAuthState(stateValue, LOGIN_PURPOSE);
  if (!code) throw new AppError(400, "GitHub did not return an authorization code");
  const tokens = await exchangeCode("github", code, state.code_verifier, fetchImpl, githubLoginRedirectUri());
  const headers = { Authorization: `Bearer ${tokens.access_token}`, Accept: "application/vnd.github+json" };
  const [user, emails] = await Promise.all([
    requestJson<GitHubUser>("GitHub", "read your profile", "https://api.github.com/user", { headers, fetchImpl }),
    requestJson<GitHubEmail[]>("GitHub", "read your email addresses", "https://api.github.com/user/emails", { headers, fetchImpl }),
  ]);
  const email = pickVerifiedEmail(emails);
  if (!email) throw new AppError(403, "Your GitHub account has no verified email address. Verify one on GitHub and try again.");
  return {
    identity: {
      kind: "github",
      subject: String(user.id),
      email,
      name: user.name ?? user.login,
      picture: user.avatar_url,
      hosted_domain: null,
    },
    tokens,
    profile: { account_id: String(user.id), account_name: user.login, metadata: {} },
    redirect_to: state.redirect_to ?? "/",
  };
}
