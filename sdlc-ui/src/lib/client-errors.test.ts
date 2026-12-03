import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("client error reporting", () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
    window.localStorage.setItem("sdlc.access_token", "private-bearer");
    window.history.replaceState(null, "", "/runs/private-project?token=secret#private");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  function fetchReporter() {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({
      error_id: JSON.parse(String(init?.body)).error_id,
      request_id: "server-request",
    }), { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("reports authenticated errors without private diagnostics, URL queries, cookies or recursive refresh", async () => {
    const fetchMock = fetchReporter();
    const { reportClientError } = await import("./client-errors");
    const error = new TypeError("Bearer private-bearer password=secret customer@example.com prompt: private payload");
    error.stack = `${error.message}\n at private (https://host/_next/static/chunks/app.js:10:2)\n at https://host/api?token=secret`;
    const reference = await reportClientError(error, "browser.boundary");
    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init?.body));
    expect(url).toMatch(/\/client-errors$/);
    expect(init).toMatchObject({ credentials: "omit", redirect: "error", headers: { Authorization: "Bearer private-bearer" } });
    expect(body).toEqual({
      error_id: reference, event: "browser.boundary", path: "/runs/[redacted]",
      message: "TypeError: Unexpected browser error (details redacted).",
      stack: "/_next/static/chunks/app.js:10:2",
    });
    expect(String(init?.body)).not.toMatch(/secret|private|customer|host|prompt|bearer/i);
  });

  it("deduplicates across global and boundary events and caps distinct reports", async () => {
    const fetchMock = fetchReporter();
    const { reportClientError } = await import("./client-errors");
    const error = new Error("same failure");
    const first = await reportClientError(error, "browser.error");
    expect(await reportClientError(error, "browser.boundary")).toBe(first);
    const duplicate = new Error(error.message);
    duplicate.stack = error.stack;
    expect(await reportClientError(duplicate, "browser.unhandled_rejection")).toBe(first);
    for (let index = 0; index < 12; index++) await reportClientError(new Error(`failure ${index}`), "browser.error");
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("skips anonymous, aborted and HTTP401 errors; handles network failures with only a fixed warning", async () => {
    const fetchMock = fetchReporter();
    const { reportClientError, sanitizeClientError } = await import("./client-errors");
    const { ApiError } = await import("./api");
    window.localStorage.removeItem("sdlc.access_token");
    await reportClientError(new Error("anonymous"), "browser.error");
    window.localStorage.setItem("sdlc.access_token", "private-bearer");
    await reportClientError(new DOMException("cancelled", "AbortError"), "browser.unhandled_rejection");
    await reportClientError(new ApiError("unauthorized", 401), "browser.unhandled_rejection");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sanitizeClientError(new TypeError("Failed to fetch")).message).toBe("Network request failed.");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockRejectedValue(new Error("private provider response"));
    await expect(reportClientError(new Error("failure"), "browser.error")).resolves.toMatch(/^[a-f0-9-]{36}$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls).toEqual([["Client error report could not be delivered."]]);
  });

  it("installs and removes both browser listeners", async () => {
    const fetchMock = fetchReporter();
    const { listenForClientErrors } = await import("./client-errors");
    const remove = vi.spyOn(window, "removeEventListener");
    const stop = listenForClientErrors();
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("runtime") }));
    const rejection = new Event("unhandledrejection");
    Object.defineProperty(rejection, "reason", { value: { token: "secret", payload: "private" } });
    window.dispatchEvent(rejection);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({ event: "browser.unhandled_rejection", message: "Error: Unexpected browser error (details redacted)." });
    stop();
    expect(remove).toHaveBeenCalledWith("error", expect.any(Function));
    expect(remove).toHaveBeenCalledWith("unhandledrejection", expect.any(Function));
  });

  it("preserves API correlation metadata and ignores a delayed response after a team change", async () => {
    const { ApiError } = await import("./api");
    const { reportClientError } = await import("./client-errors");
    let resolve!: (response: Response) => void;
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>((done) => { resolve = done; }));
    vi.stubGlobal("fetch", fetchMock);
    const pending = reportClientError(new ApiError("private detail", 500, "api-request", "INTERNAL_ERROR"), "browser.boundary");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ request_id: "api-request", error_code: "INTERNAL_ERROR" });
    window.localStorage.setItem("sdlc.team_change", "another-team");
    resolve(new Response(JSON.stringify({ error_id: "123e4567-e89b-42d3-a456-426614174000" }), { status: 202 }));
    await expect(pending).resolves.toBe("api-request");
  });
});
