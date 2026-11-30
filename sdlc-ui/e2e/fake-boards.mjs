// Minimal stand-in for the Azure Boards REST API, so the end-to-end suite can start fix runs without a real tracker.
// The e2e seed (sdlc-admin/scripts/e2e-seed.ts) points the test project's ticket integration at this server.
import http from "node:http";

const port = Number(process.env.E2E_BOARDS_PORT ?? 4010);
const PROJECT = "E2E";

function workItem(base, organization, id) {
  return {
    id: Number(id),
    fields: {
      "System.TeamProject": PROJECT,
      "System.Title": `Greeting shows the wrong name (#${id})`,
      "System.WorkItemType": "Bug",
      "System.State": "Active",
      "System.Tags": "e2e; agent-fix",
      "System.CreatedDate": "2026-01-01T00:00:00Z",
      "System.ChangedDate": "2026-01-02T00:00:00Z",
      "System.Description": "<p>The home page greets every user as &quot;World&quot;.</p>",
      "Microsoft.VSTS.Common.AcceptanceCriteria": "<p>The greeting uses the signed-in user's name.</p>",
      "Microsoft.VSTS.Common.Priority": 2,
    },
    relations: [],
    _links: { html: { href: `${base}/${organization}/${PROJECT}/_workitems/edit/${id}` } },
  };
}

const server = http.createServer((request, response) => {
  const host = request.headers.host ?? `127.0.0.1:${port}`;
  const url = new URL(request.url ?? "/", `http://${host}`);
  const send = (status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === "/health") return send(200, { status: "ok" });
  const item = /^\/([^/]+)\/([^/]+)\/_apis\/wit\/workitems\/(\d+)(\/comments)?$/i.exec(url.pathname);
  if (item) {
    const [, organization, project, id, comments] = item;
    if (decodeURIComponent(project).toLowerCase() !== PROJECT.toLowerCase()) return send(404, { message: "project not found" });
    if (comments) return request.method === "POST" ? send(200, { id: 1 }) : send(200, { comments: [] });
    return send(200, workItem(`http://${host}`, organization, id));
  }
  const project = /^\/([^/]+)\/_apis\/projects\/([^/]+)$/i.exec(url.pathname);
  if (project) return send(200, { id: "e2e-project", name: decodeURIComponent(project[2]) });
  return send(404, { message: `no fake for ${request.method} ${url.pathname}` });
});

server.listen(port, "127.0.0.1", () => console.log(`Fake Azure Boards listening on http://127.0.0.1:${port}`));
