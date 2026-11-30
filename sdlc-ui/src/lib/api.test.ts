import { describe, expect, it, vi } from "vitest";
import { parseSseFrame, readEvents } from "./api";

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
