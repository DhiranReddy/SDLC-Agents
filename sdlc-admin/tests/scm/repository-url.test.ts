import assert from "node:assert/strict";
import test from "node:test";
import { parseRepositoryUrl, pullRequestCreateUrl, ScmError } from "../../src/scm/repository-url.js";

test("GitHub URLs normalize to owner/name without .git", () => {
  assert.deepEqual(parseRepositoryUrl("github", "https://github.com/acme/payments.git"), {
    provider: "github",
    url: "https://github.com/acme/payments",
    host: "github.com",
    owner: "acme",
    azure_project: null,
    name: "payments",
  });
});

test("Azure DevOps URLs parse from dev.azure.com and visualstudio.com forms", () => {
  const expected = {
    provider: "azure_devops",
    url: "https://dev.azure.com/contoso/Web%20Apps/_git/portal",
    host: "dev.azure.com",
    owner: "contoso",
    azure_project: "Web Apps",
    name: "portal",
  };
  assert.deepEqual(parseRepositoryUrl("azure_devops", "https://contoso@dev.azure.com/contoso/Web%20Apps/_git/portal"), expected);
  assert.deepEqual(parseRepositoryUrl("azure_devops", "https://contoso.visualstudio.com/DefaultCollection/Web%20Apps/_git/portal"), expected);
});

test("unsupported or unsafe repository URLs are rejected", () => {
  for (const [provider, url] of [
    ["github", "http://github.com/acme/payments"],
    ["github", "https://user:token@github.com/acme/payments"],
    ["github", "https://gitlab.com/acme/payments"],
    ["github", "https://github.com/acme"],
    ["azure_devops", "https://dev.azure.com/contoso/project/portal"],
    ["azure_devops", "https://github.com/acme/payments"],
  ] as const) {
    assert.throws(() => parseRepositoryUrl(provider, url), ScmError, `${provider} ${url}`);
  }
});

test("manual PR forms preserve the exact source and base branches for GitHub and Azure", () => {
  const github = new URL(pullRequestCreateUrl(parseRepositoryUrl("github", "https://github.com/acme/payments.git"), "release/2026.12", "feature/SCRUM-42"));
  assert.equal(github.origin, "https://github.com");
  assert.equal(decodeURIComponent(github.pathname), "/acme/payments/compare/release/2026.12...feature/SCRUM-42");
  assert.equal(github.searchParams.get("expand"), "1");
  const azure = new URL(pullRequestCreateUrl(parseRepositoryUrl("azure_devops", "https://dev.azure.com/contoso/Web%20Apps/_git/portal"), "release/2026.12", "feature/SCRUM-42"));
  assert.equal(azure.pathname, "/contoso/Web%20Apps/_git/portal/pullrequestcreate");
  assert.equal(azure.searchParams.get("sourceRef"), "feature/SCRUM-42");
  assert.equal(azure.searchParams.get("targetRef"), "release/2026.12");
});
