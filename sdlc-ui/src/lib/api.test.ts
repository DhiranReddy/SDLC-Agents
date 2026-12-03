import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, parseSseFrame, readEvents, request } from "./api";

describe("API support references", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("keeps status and detail, prefers the body reference, and falls back to safe headers", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "Try later", code: "SERVICE_BUSY", request_id: "body-id" }), { status: 503, headers: { "x-request-id": "header-id" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "Try later", request_id: "unsafe\nreference" }), { status: 503, headers: { "x-request-id": "header-id" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "Original error" }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(request("/test")).rejects.toMatchObject({ status: 503, code: "SERVICE_BUSY", requestId: "body-id", message: "Try later (Reference: body-id)" });
    await expect(request("/test")).rejects.toMatchObject({ requestId: "header-id", message: "Try later (Reference: header-id)" });
    await expect(request("/test")).rejects.toMatchObject({ status: 400, message: "Original error", requestId: undefined });
    expect(new ApiError("Legacy", 422)).toMatchObject({ status: 422, message: "Legacy" });
  });

  it("normalizes network errors but preserves aborts", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch https://private?token=secret")).mockRejectedValueOnce(new DOMException("Stopped", "AbortError")));
    await expect(request("/test")).rejects.toMatchObject({ status: 0, message: "Unable to reach the server. Check your connection and try again." });
    await expect(request("/test")).rejects.toMatchObject({ name: "AbortError", message: "Stopped" });
  });
});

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

  it("uses a refreshed token from another tab without starting another refresh", async () => {
    const { api } = await load();
    window.localStorage.setItem("sdlc.access_token", "old");
    let resolve!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [] })));
    vi.stubGlobal("fetch", fetchMock);
    const pending = api.runs();
    window.localStorage.setItem("sdlc.access_token", "refreshed");
    resolve(unauthorized());
    await expect(pending).resolves.toEqual({ items: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchMock.mock.calls[1][1].headers).get("Authorization")).toBe("Bearer refreshed");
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

  it("rejects an old account's successful response after another account signs in", async () => {
    const { api } = await load();
    window.localStorage.setItem("sdlc.access_token", "account-a");
    let resolve!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
    const pending = api.runs();
    window.localStorage.setItem("sdlc.access_token", "account-b");
    window.localStorage.setItem("sdlc.auth_context", "account-b");
    resolve(new Response(JSON.stringify({ items: ["private"] })));
    await expect(pending).rejects.toThrow("account or team changed");
  });

  it("does not overwrite a new account with a delayed refresh or retry its old request", async () => {
    const { api, navigate } = await load();
    window.localStorage.setItem("sdlc.access_token", "account-a");
    let resolve!: (response: Response) => void;
    const fetchMock = vi.fn().mockResolvedValueOnce(unauthorized())
      .mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }));
    vi.stubGlobal("fetch", fetchMock);
    const pending = api.runs();
    await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
    window.localStorage.setItem("sdlc.access_token", "account-b");
    window.localStorage.setItem("sdlc.auth_context", "account-b");
    resolve(new Response(JSON.stringify({ access_token: "refreshed-a" })));
    await expect(pending).rejects.toThrow("account or team changed");
    expect(window.localStorage.getItem("sdlc.access_token")).toBe("account-b");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("invalidates only team changes for the same authentication session", async () => {
    const { api, subscribeContextChange } = await load();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: "user", org: { id: "team" }, session: { id: "session-a" },
    }))));
    await api.me();
    const changed = vi.fn();
    const unsubscribe = subscribeContextChange(changed);
    window.dispatchEvent(new StorageEvent("storage", { key: "sdlc.team_change", newValue: JSON.stringify({ sessionId: "session-b" }) }));
    expect(changed).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent("storage", { key: "sdlc.team_change", newValue: JSON.stringify({ sessionId: "session-a" }) }));
    expect(changed).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("allows parallel initial profile loads after a previous team switch", async () => {
    const { api } = await load();
    window.localStorage.setItem("sdlc.team_change", JSON.stringify({ sessionId: "session-a", nonce: "previous-switch" }));
    const profile = { id: "user", org: { id: "team" }, session: { id: "session-a" } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(profile))));
    await expect(Promise.all([api.me(), api.me()])).resolves.toEqual([profile, profile]);
  });

  it("stops an old stream without delivering later events when the account changes", async () => {
    const { readEvents, publishAccountChange } = await load();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    const onEvent = vi.fn();
    const pending = readEvents(new Response(body), onEvent, new AbortController().signal);
    controller.enqueue(new TextEncoder().encode('event: progress\ndata: {"id":1}\n\n'));
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1));
    publishAccountChange();
    await expect(pending).rejects.toThrow("account or team changed");
    expect(onEvent).toHaveBeenCalledTimes(1);
  });
});
