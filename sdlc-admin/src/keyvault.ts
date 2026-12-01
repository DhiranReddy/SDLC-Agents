/** Reads one secret from Azure Key Vault with the host's managed identity (App Service / Container Apps or VM IMDS); no SDK needed. */
type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;

const VAULT_RESOURCE = "https://vault.azure.net";
const secretUriPattern = /^https:\/\/[a-z0-9-]+\.vault\.(azure\.net|azure\.cn|usgovcloudapi\.net)\/secrets\/[A-Za-z0-9-]+(\/[A-Za-z0-9]+)?\/?$/;

export function isKeyVaultSecretUri(uri: string): boolean {
  return secretUriPattern.test(uri);
}

async function managedIdentityToken(fetchImpl: FetchFn, env: NodeJS.ProcessEnv): Promise<string> {
  const clientId = env.AZURE_CLIENT_ID ? `&client_id=${encodeURIComponent(env.AZURE_CLIENT_ID)}` : "";
  const response = env.IDENTITY_ENDPOINT && env.IDENTITY_HEADER
    ? await fetchImpl(`${env.IDENTITY_ENDPOINT}?api-version=2019-08-01&resource=${encodeURIComponent(VAULT_RESOURCE)}${clientId}`, {
      headers: { "X-IDENTITY-HEADER": env.IDENTITY_HEADER },
    })
    : await fetchImpl(`http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=${encodeURIComponent(VAULT_RESOURCE)}${clientId}`, {
      headers: { Metadata: "true" },
    });
  if (!response.ok) throw new Error(`managed identity token request failed with HTTP ${response.status}`);
  const body = await response.json() as { access_token?: string };
  if (!body.access_token) throw new Error("managed identity returned no access token");
  return body.access_token;
}

export async function fetchKeyVaultSecret(secretUri: string, fetchImpl: FetchFn = fetch, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (!isKeyVaultSecretUri(secretUri)) {
    throw new Error("security.encryption_key_vault_secret_uri must look like https://<vault>.vault.azure.net/secrets/<name>[/<version>]");
  }
  try {
    const token = await managedIdentityToken(fetchImpl, env);
    const response = await fetchImpl(`${secretUri.replace(/\/$/, "")}?api-version=7.4`, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json() as { value?: string };
    if (!body.value) throw new Error("the secret has no value");
    return body.value.trim();
  } catch (error) {
    throw new Error(`Cannot read the encryption key from Azure Key Vault (${secretUri}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
