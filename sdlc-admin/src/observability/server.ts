import { createServer, type Server } from "node:http";
import { operatorAccess, registerDatabaseGauges } from "./routes.js";
import { PROMETHEUS_CONTENT_TYPE, registry } from "./metrics.js";

/** Serves GET /metrics from a standalone worker process (same token rules as the API). */
export function startMetricsServer(port: number, host = "0.0.0.0"): Promise<Server> {
  registerDatabaseGauges();
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method !== "GET" || request.url?.split("?")[0] !== "/metrics") {
        response.writeHead(404).end();
        return;
      }
      const access = operatorAccess(request.headers.authorization);
      if (access !== "ok") {
        response.writeHead(access === "disabled" ? 404 : 401).end();
        return;
      }
      const body = await registry.render();
      response.writeHead(200, { "content-type": PROMETHEUS_CONTENT_TYPE }).end(body);
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
