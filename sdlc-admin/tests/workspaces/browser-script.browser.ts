import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { browserScript } from "../../src/workspaces/browser-script.js";
import { browserResultSchema } from "../../src/workspaces/docker-preview.js";

test("the actual browser runner captures both viewports and detects console, overflow and accessibility failures", { timeout: 120_000 }, async () => {
  const require = createRequire(import.meta.url);
  const directory = await mkdtemp(path.join(os.tmpdir(), "sdlc-browser-fixture-"));
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    const broken = request.url === "/broken";
    response.end(`<!doctype html><html lang="en"><head><title>Trusted browser fixture</title></head><body><main><h1>Preview fixture</h1>
      ${broken ? '<div style="width:2200px">Overflow</div><img src="/image"><script>console.error("Actual fixture error");fetch("https://blocked.invalid/resource").catch(()=>{});</script>' : "<p>Healthy local fixture.</p>"}
      </main></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture port");
  const script = path.join(directory, "verify.cjs");
  try {
    await writeFile(script, browserScript);
    for (const resource of ["/", "/broken"]) {
      const { stdout } = await promisify(execFileCallback)(process.execPath, [
        script, JSON.stringify({ port: address.port, path: resource }),
        path.dirname(require.resolve("playwright-core/package.json")), require.resolve("axe-core/axe.min.js"),
      ], { timeout: 55_000, maxBuffer: 8 * 1024 * 1024 });
      const report = browserResultSchema.parse(JSON.parse(stdout));
      assert.deepEqual(report.viewports.map((view) => view.name), ["desktop", "mobile"]);
      assert.equal(report.screenshots.length, 2);
      assert.ok(report.screenshots.every((image) => Buffer.from(image.data, "base64").subarray(1, 4).toString() === "PNG"));
      for (const view of report.viewports) {
        assert.equal(view.http_status, 200);
        assert.equal(view.horizontal_overflow, resource === "/broken");
        if (resource === "/broken") {
          assert.ok(view.console_errors.some((message) => message.includes("Actual fixture error")));
          assert.ok(view.violations.some((violation) => violation.id === "image-alt"));
          assert.ok(view.blocked_origins.includes("https://blocked.invalid"));
        } else {
          assert.deepEqual(view.console_errors, []);
          assert.deepEqual(view.violations, []);
          assert.deepEqual(view.blocked_origins, []);
        }
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
