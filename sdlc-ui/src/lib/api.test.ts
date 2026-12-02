import { afterEach, describe, expect, it, vi } from "vitest";
import { api, parseSseFrame, readEvents } from "./api";

describe("parseSseFrame", () => {
  it("reads the event name and JSON data", () => {
    expect(parseSseFrame('event: delta\ndata: {"text":"Hi"}')).toEqual({ event: "delta", data: { text: "Hi" } });
  });

  it("defaults the event to message and joins multi-line data with CRLF endings", () => {
    expect(parseSseFrame('data: {"a":\r\ndata: 1}')).toEqual({ event: "message", data: { a: 1 } });
  });

  it("ignores comments, frames without data and malformed JSON", () => {
    expect(parseSseFrame(": keep-alive")).toBeNull();
    expect(parseSseFrame("event: ping")).toBeNull();
    expect(parseSseFrame("event: delta\ndata: {broken")).toBeNull();
  });
});

describe("readEvents", () => {
  it("reassembles frames split across chunks and flushes the last unterminated frame", async () => {
    const encoder = new TextEncoder();
    const chunks = ['event: delta\ndata: {"text":"Hel', 'lo"}\n\n: ping\n\nevent: bad\ndata: nope\n\n', 'event: done\ndata: {"ok":true}'];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const onEvent = vi.fn();
    await readEvents(new Response(body), onEvent, new AbortController().signal);
    expect(onEvent.mock.calls).toEqual([["delta", { text: "Hello" }], ["done", { ok: true }]]);
  });
});

describe("run activity stream", () => {
  it("resumes after the supplied event id, forwards progress and reports completion", async () => {
    window.localStorage.setItem("sdlc.access_token", "test-token");
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(
      'event: progress\ndata: {"id":14,"step":"fixing","level":"info","message":"Updated"}\n\n'
      + 'event: complete\ndata: {"status":"ready_for_test"}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ));
    vi.stubGlobal("fetch", fetchMock);
    const onProgress = vi.fn();
    try {
      await expect(api.streamRunEvents("run-1", 12, onProgress, new AbortController().signal)).resolves.toBe(true);
      expect(String(fetchMock.mock.calls[0][0])).toContain("/runs/run-1/events/stream?after_id=12");
      expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("Authorization")).toBe("Bearer test-token");
      expect(onProgress).toHaveBeenCalledWith({ id: 14, step: "fixing", level: "info", message: "Updated" });
    } finally {
      vi.unstubAllGlobals();
      window.localStorage.removeItem("sdlc.access_token");
    }
  });
});

describe("session expiry", () => {
  const unauthorized = () => new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 });

  async function load() {
    vi.resetModules();
    const toastError = vi.fn();
    vi.doMock("sonner", () => ({ toast: { error: toastError } }));
    const mod = await import("./api");
    const navigate = vi.fn();
    mod.setSessionExpiredNavigator(navigate);
    return { ...mod, toastError, navigate };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("sonner");
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("retries once after a successful refresh", async () => {
    const { api, navigate } = await load();
    window.localStorage.setItem("sdlc.access_token", "old");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(unauthorized())
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "new" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.runs()).resolves.toEqual({ items: [] });
    expect(new Headers(fetchMock.mock.calls[2][1].headers).get("Authorization")).toBe("Bearer new");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("clears the session and redirects to login once when parallel requests 401 and refresh fails", async () => {
    const { api, navigate, toastError } = await load();
    window.history.replaceState(null, "", "/runs/abc?tab=logs");
    window.localStorage.setItem("sdlc.access_token", "expired");
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => unauthorized());
    vi.stubGlobal("fetch", fetchMock);
    await Promise.allSettled([api.runs(), api.projects(), api.me()]);
    await expect(api.runs()).rejects.toThrow("Not authenticated");
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(`/login?redirect_to=${encodeURIComponent("/runs/abc?tab=logs")}`);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem("sdlc.access_token")).toBeNull();
    // 3 requests + one shared refresh + the last request, which no longer tries to refresh.
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/refresh"))).toHaveLength(1);
  });

  it("does not treat a 401 from the sign-in endpoints as an expired session", async () => {
    const { api, navigate } = await load();
    window.localStorage.setItem("sdlc.access_token", "stale");
    vi.stubGlobal("fetch", vi.fn(async () => unauthorized()));
    await expect(api.signIn({ email: "a@b.c", password: "nope" })).rejects.toThrow();
    await expect(api.logout()).rejects.toThrow();
    expect(navigate).not.toHaveBeenCalled();
  });
});
