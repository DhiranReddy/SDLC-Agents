import assert from "node:assert/strict";
import test from "node:test";
import type { FetchLike } from "../../src/http.js";
import { AzureBoardsClient } from "../../src/tickets/azure-boards.js";
import { adfToText, htmlToText, imageMimeType, normalizeTicketReference, type TicketConnection } from "../../src/tickets/common.js";
import { JiraClient } from "../../src/tickets/jira.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

type Call = { url: string; method: string; auth?: string; content_type?: string; body?: string };

function fakeFetch(routes: Array<[string, () => Response]>, calls: Call[] = []): FetchLike {
  return async (url, init) => {
    const headers = init?.headers as Record<string, string>;
    calls.push({
      url,
      method: init?.method ?? "GET",
      auth: headers?.Authorization,
      content_type: headers?.["Content-Type"],
      body: init?.body as string | undefined,
    });
    const match = routes.find(([prefix]) => url.startsWith(prefix));
    return match ? match[1]() : json({ message: "not found" }, 404);
  };
}

const jira: TicketConnection = {
  provider: "jira",
  api_base: "https://api.atlassian.com/ex/jira/cloud-1",
  site_url: "https://acme.atlassian.net",
  project_key: "BUG",
  token: "oauth-token",
  acceptance_criteria_field: null,
};

const azure: TicketConnection = {
  provider: "azure_boards",
  api_base: "https://dev.azure.com/contoso",
  site_url: "https://dev.azure.com/contoso",
  project_key: "Web Apps",
  token: "entra-token",
  acceptance_criteria_field: null,
};

test("Jira references accept casing, spaces and natural sentences without weakening project scope", async () => {
  const calls: Call[] = [];
  const client = new JiraClient({ ...jira, project_key: "SCRUM" }, fakeFetch([
    ["https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue/SCRUM-5", () => json({ key: "SCRUM-5", fields: { summary: "Fix login" } })],
  ], calls));
  for (const reference of ["SCRUM-5", "scrum-5", "scrum 5", "please fix scrum 5", "can you work on scrum - 5?", "ticket #5", "#5"]) {
    const ticket = await client.getTicket(reference);
    assert.equal(ticket.ticket_id, "SCRUM-5");
  }
  assert.ok(calls.every((call) => call.url.includes("/issue/SCRUM-5?")));
  for (const reference of ["OPS-5", "please fix OPS-5"]) {
    assert.throws(() => client.issueKey(reference), /not in the connected Jira project/);
  }
  assert.throws(() => client.issueKey("fix scrum 5 and SCRUM-6"), /choose one ticket/);
  assert.throws(() => client.issueKey("ops 5"), /not a Jira issue key/);
  assert.throws(() => client.issueKey("upgrade version 5"), /not a Jira issue key/);
});

test("ticket normalization recognizes only connected spaced keys in prose and refuses ambiguity", () => {
  assert.equal(normalizeTicketReference("please investigate scrum 5 after step 2", ["SCRUM", "OPS"]), "SCRUM-5");
  assert.equal(normalizeTicketReference("SCRUM-5 and scrum 5", ["SCRUM"]), "SCRUM-5");
  assert.equal(normalizeTicketReference("please fix issue number 5"), "5");
  assert.equal(normalizeTicketReference("upgrade version 5"), "upgrade version 5");
  assert.equal(normalizeTicketReference("fix some_scrum 5", ["SCRUM"]), "fix some_scrum 5");
  assert.equal(normalizeTicketReference("fix scrum 5abc", ["SCRUM"]), "fix scrum 5abc");
  assert.throws(() => normalizeTicketReference("fix scrum 5 and ops 6", ["SCRUM", "OPS"]), /choose one ticket/);
  assert.throws(() => normalizeTicketReference("fix issue 5 and ticket 6"), /choose one ticket/);
});

test("rich text from HTML and Atlassian Document Format becomes readable plain text", () => {
  assert.equal(htmlToText("<p>Login fails&nbsp;after reset</p><ul><li>Step &amp; one</li><li>Two</li></ul>"), "Login fails after reset\n- Step & one\n- Two");
  assert.equal(
    adfToText({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Given a user" }] },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "button enabled" }] }] }] },
      ],
    }),
    "Given a user\n- button enabled",
  );
  assert.equal(imageMimeType({ name: "screen.PNG", mime_type: null }), "image/png");
  assert.equal(imageMimeType({ name: "trace.log", mime_type: "text/plain" }), null);
});

test("Jira issues are read through the OAuth gateway with acceptance criteria, comments and attachments", async () => {
  const calls: Call[] = [];
  const client = new JiraClient(
    jira,
    fakeFetch(
      [
        [
          "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue/BUG-7325",
          () =>
            json({
              key: "BUG-7325",
              names: { customfield_10035: "Acceptance Criteria" },
              fields: {
                summary: "Login button disabled after password reset",
                issuetype: { name: "Bug" },
                status: { name: "To Do" },
                attachment: [{ id: "10001", filename: "screen.png", content: "https://acme.atlassian.net/att/10001", size: 10, mimeType: "image/png" }],
                comment: { comments: [{ author: { displayName: "Ravi" }, created: "2026-11-02", body: {} }] },
              },
              renderedFields: {
                description: "<p>The button stays disabled.</p>",
                customfield_10035: "<ol><li>Button is enabled</li></ol>",
                comment: { comments: [{ body: "<p>Seen on Chrome</p>" }] },
              },
            }),
        ],
      ],
      calls,
    ),
  );
  const ticket = await client.getTicket("7325");
  assert.equal(ticket.url, "https://acme.atlassian.net/browse/BUG-7325");
  assert.equal(ticket.acceptance_criteria, "- Button is enabled");
  assert.deepEqual(ticket.comments, [{ author: "Ravi", created_at: "2026-11-02", body: "Seen on Chrome" }]);
  assert.equal(ticket.attachments[0].id, "10001");
  assert.equal(calls[0].auth, "Bearer oauth-token");
  assert.throws(() => client.issueKey("OPS-1"), /not in the connected Jira project/);
});

test("comments are posted as Atlassian Document Format and Azure HTML", async () => {
  const jiraCalls: Call[] = [];
  await new JiraClient(jira, fakeFetch([["https://api.atlassian.com/", () => json({ id: "1" }, 201)]], jiraCalls)).addComment(
    "BUG-1",
    "Fix ready\n\nBranch: ai-fix/BUG-1",
  );
  assert.equal(jiraCalls[0].method, "POST");
  assert.match(jiraCalls[0].url, /\/issue\/BUG-1\/comment$/);
  assert.equal(JSON.parse(jiraCalls[0].body ?? "{}").body.content.length, 2);

  const azureCalls: Call[] = [];
  await new AzureBoardsClient(azure, fakeFetch([["https://dev.azure.com/", () => json({ id: 1 })]], azureCalls)).addComment("7325", "<b>x</b>");
  assert.equal(JSON.parse(azureCalls[0].body ?? "{}").text, "<p>&lt;b&gt;x&lt;/b&gt;</p>");
});

test("approved status sync uses an available Jira transition or Azure Boards JSON Patch", async () => {
  const jiraCalls: Call[] = [];
  const jiraClient = new JiraClient(
    jira,
    fakeFetch(
      [["https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue/BUG-7/transitions", () => json({ transitions: [{ id: "31", name: "In Progress" }] })]],
      jiraCalls,
    ),
  );
  await jiraClient.setStatus("BUG-7", "in progress");
  assert.equal(jiraCalls[0].method, "GET");
  assert.equal(jiraCalls[1].method, "POST");
  assert.deepEqual(JSON.parse(jiraCalls[1].body ?? "{}"), { transition: { id: "31" } });
  await assert.rejects(jiraClient.setStatus("BUG-7", "Done"), /no available transition named/);

  const azureCalls: Call[] = [];
  await new AzureBoardsClient(azure, fakeFetch([["https://dev.azure.com/", () => json({ id: 7325 })]], azureCalls)).setStatus("7325", "Active");
  assert.equal(azureCalls[0].method, "PATCH");
  assert.equal(azureCalls[0].content_type, "application/json-patch+json");
  assert.deepEqual(JSON.parse(azureCalls[0].body ?? "[]"), [{ op: "add", path: "/fields/System.State", value: "Active" }]);
});

test("Azure Boards work items are normalized, scoped to the project, and attachments stay in the organization", async () => {
  const base = "https://dev.azure.com/contoso/Web%20Apps/_apis/wit";
  const workItem = (teamProject: string) => () =>
    json({
      id: 7325,
      fields: {
        "System.TeamProject": teamProject,
        "System.Title": "Checkout total is wrong",
        "System.State": "Active",
        "System.Tags": "checkout; payments",
        "Microsoft.VSTS.TCM.ReproSteps": "<div>Add two items</div>",
        "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>Total includes tax</li></ul>",
      },
      relations: [
        {
          rel: "AttachedFile",
          url: "https://dev.azure.com/contoso/_apis/wit/attachments/0f1e2d3c-aaaa-bbbb-cccc-111122223333",
          attributes: { name: "screen.png", resourceSize: 99 },
        },
      ],
    });
  const comments = () => json({ comments: [{ text: "<p>Repro on prod</p>", createdBy: { displayName: "Ravi" }, createdDate: "2026-11-03" }] });
  const calls: Call[] = [];
  const client = new AzureBoardsClient(
    azure,
    fakeFetch(
      [
        [`${base}/workItems/7325/comments`, comments],
        [`${base}/workitems/7325`, workItem("Web Apps")],
      ],
      calls,
    ),
  );
  const ticket = await client.getTicket("#7325");
  assert.deepEqual(ticket.labels, ["checkout", "payments"]);
  assert.equal(ticket.acceptance_criteria, "- Total includes tax");
  assert.equal(ticket.steps_to_reproduce, "Add two items");
  assert.equal(calls[0].auth, "Bearer entra-token");

  await assert.rejects(
    new AzureBoardsClient(azure, fakeFetch([[`${base}/workitems/7325`, workItem("Other")]])).getTicket("7325"),
    /not in the connected project/,
  );
  await assert.rejects(
    client.downloadAttachment({ id: "x", name: "a.png", url: "https://evil.example.com/a.png", size: null, mime_type: null }, 1000),
    /not in the connected organization/,
  );
});
