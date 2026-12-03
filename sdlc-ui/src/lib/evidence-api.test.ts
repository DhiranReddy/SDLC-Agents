import { afterEach, expect, it, vi } from "vitest";
import { evidenceApi } from "./evidence-api";

afterEach(() => { vi.unstubAllGlobals(); window.localStorage.clear(); });

it("downloads artifacts using the current bearer session without putting it in the URL", async () => {
  window.localStorage.setItem("sdlc.access_token", "session-token");
  const fetcher = vi.fn().mockResolvedValue(new Response("report", { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  expect(await (await evidenceApi.artifact("run", "artifact")).text()).toBe("report");
  const [url, options] = fetcher.mock.calls[0];
  expect(url).toContain("/runs/run/evidence/artifacts/artifact");
  expect(url).not.toContain("session-token");
  expect((options.headers as Headers).get("Authorization")).toBe("Bearer session-token");
  expect(options.cache).toBe("no-store");
});

it("reports an expired session instead of treating an error response as a download", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
  await expect(evidenceApi.artifact("run", "artifact")).rejects.toThrow("Session expired");
});
