import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { AgentStopped, runAgent } from "../../src/agent/loop.js";
import { McpToolbox, ok } from "../../src/agent/toolbox.js";
import { attachmentBlocks, checkAttachmentCount, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_TEXT, validateAttachment } from "../../src/chat/attachments.js";
import { TOOL_GROUPS } from "../../src/chat/options.js";
import { nextPlanStatus, planMarkdown } from "../../src/chat/plans.js";
import { parseSseFrames, sseFrame } from "../../src/chat/sse.js";
import { TOOL_LABELS, toolLabel, toolSummary } from "../../src/chat/tools.js";

test("SSE frames round-trip and keep the unfinished tail", () => {
  const frame = sseFrame("delta", { text: "multi\nline" });
  assert.equal(frame, 'event: delta\ndata: {"text":"multi\\nline"}\n\n');
  const stream = frame + ": keepalive\n\n" + sseFrame("tool", { id: "t1" }).replace(/\n/g, "\r\n") + 'event: done\ndata: {"id"';
  const { events, rest } = parseSseFrames(stream);
  assert.deepEqual(events, [{ event: "delta", data: { text: "multi\nline" } }, { event: "tool", data: { id: "t1" } }]);
  assert.equal(rest, 'event: done\ndata: {"id"');
  assert.deepEqual(parseSseFrames(`${rest}: 1}\n\n`).events, [{ event: "done", data: { id: 1 } }]);
  assert.deepEqual(parseSseFrames("data: {broken\n\n").events, []);
});

test("tool calls get readable labels and short summaries", () => {
  assert.equal(toolLabel("get_ticket"), "Read ticket");
  assert.equal(toolLabel("start_fix"), "Started fix run");
  assert.equal(toolLabel("search_wiki_pages"), "Search wiki pages");
  assert.equal(toolLabel("getIssue"), "Get issue");
  for (const tool of TOOL_GROUPS.flatMap((group) => group.tools)) assert.ok(TOOL_LABELS[tool], `${tool} needs a label`);

  assert.equal(toolSummary({ ticket_id: "BUG-7", project_name: "Payments" }), "BUG-7 · Payments");
  assert.equal(toolSummary({ run_id: "0123456789abcdef" }), "run 01234567");
  assert.equal(toolSummary({}, { is_error: true, text: "\nProject not found\nmore" }), "Project not found");
  assert.equal(toolSummary({ ticket_id: "1" }, { is_error: false, text: "{...}" }), "1");
});

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("attachments accept real images and text files only, within the limits", () => {
  assert.equal(validateAttachment({ file_name: "shot.png", mime_type: "image/png", data_base64: png.toString("base64") }).mime_type, "image/png");
  assert.equal(validateAttachment({ file_name: "shot.png", mime_type: "image/png", data_base64: `data:image/png;base64,${png.toString("base64")}` }).content.length, png.length);
  assert.throws(() => validateAttachment({ file_name: "fake.png", mime_type: "image/png", data_base64: Buffer.from("<svg/>").toString("base64") }), /not a valid PNG/);
  assert.throws(() => validateAttachment({ file_name: "a.svg", mime_type: "image/svg+xml", data_base64: Buffer.from("<svg/>").toString("base64") }), /Only images/);
  assert.throws(() => validateAttachment({ file_name: "a.exe", mime_type: "application/octet-stream", data_base64: "TVqQ" }), /Only images/);

  const text = (fileName: string, mimeType: string, body = "hello") => validateAttachment({ file_name: fileName, mime_type: mimeType, data_base64: Buffer.from(body).toString("base64") });
  assert.equal(text("build.log", "").mime_type, "text/plain");
  assert.equal(text("notes.md", "application/octet-stream").mime_type, "text/markdown");
  assert.equal(text("page.html", "text/html").mime_type, "text/plain", "text is never served as HTML");
  assert.equal(text("data.json", "application/json").mime_type, "application/json");
  assert.equal(text("../../etc/passwd.txt", "text/plain").file_name, ".._.._etc_passwd.txt");
  assert.throws(() => text("bin.txt", "text/plain", "a\0b"), /does not look like text/);
  assert.throws(() => text("empty.txt", "text/plain", ""), /empty/);
  assert.throws(() => validateAttachment({ file_name: "a.txt", mime_type: "text/plain", data_base64: "@@@" }), /not valid base64/);
  assert.throws(() => text("big.log", "text/plain", "x".repeat(MAX_ATTACHMENT_BYTES + 1)), /at most 5 MB/);

  checkAttachmentCount(5);
  assert.throws(() => checkAttachmentCount(6), /at most 5 files/);
});

test("attachments become image and text blocks for the model, with long text truncated", () => {
  const [image, file] = attachmentBlocks([
    { file_name: "shot.png", mime_type: "image/png", content: png },
    { file_name: "big.log", mime_type: "text/plain", content: Buffer.from("y".repeat(MAX_ATTACHMENT_TEXT + 10)) },
  ]);
  assert.deepEqual(image, { type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } });
  assert.equal(file.type, "text");
  assert.ok(file.type === "text" && file.text.startsWith("Attached file big.log:\n```\n") && file.text.includes("truncated, 10 more characters"));
});

test("a plan can be approved or rejected once, while it is pending", () => {
  assert.equal(nextPlanStatus("pending", "approve"), "approved");
  assert.equal(nextPlanStatus("pending", "reject"), "rejected");
  assert.throws(() => nextPlanStatus("approved", "reject"), /already approved/);
  assert.throws(() => nextPlanStatus("rejected", "approve"), /already rejected/);
  assert.throws(() => nextPlanStatus("superseded", "approve"), /newer plan/);
  const markdown = planMarkdown({ ticket_id: "BUG-1", project_name: "Pay", summary: "Fix rounding.", steps: ["a", "b"], files: ["src/x.ts"], tests: [], risks: ["none"] });
  assert.match(markdown, /\*\*Proposed plan for BUG-1\*\* \(Pay\)/);
  assert.match(markdown, /1\. a\n2\. b/);
});

test("direct user requests can be planned without a ticket number", () => {
  const markdown = planMarkdown({
    user_request: { title: "Add account recovery", description: "Let users reset passwords.", kind: "feature" },
    project_name: "Pay",
    summary: "Add a reset flow.",
    steps: ["Add the API", "Add the form"],
    files: [],
    tests: ["Test token expiry"],
    risks: [],
  });
  assert.match(markdown, /\*\*Proposed plan for Add account recovery\*\* \(Pay\)/);
  assert.match(markdown, /\*\*Request\*\*\nLet users reset passwords\./);
  assert.match(markdown, /- Test token expiry/);
  assert.doesNotMatch(markdown, /BUG-\d+/);
});

/** Fake Anthropic streaming client replaying scripted responses. */
function fakeClient(responses: Array<Anthropic.Messages.ContentBlock[]>, calls: { streamed: number }) {
  const stream = (_params: unknown, options?: { signal?: AbortSignal }) => {
    const content = responses.shift()!;
    const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
    return {
      on(event: string, handler: (...args: unknown[]) => void) {
        (handlers[event] ??= []).push(handler);
        return this;
      },
      async finalMessage() {
        calls.streamed++;
        if (options?.signal?.aborted) throw new Error("aborted");
        for (const block of content) {
          if (block.type !== "text") continue;
          for (const handler of handlers.streamEvent ?? []) handler({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
          for (const piece of block.text.match(/.{1,4}/gs) ?? []) for (const handler of handlers.text ?? []) handler(piece, "");
        }
        return {
          content,
          stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn",
          usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        };
      },
    };
  };
  return { messages: { stream, create: () => { throw new Error("create must not be used when streaming"); } } } as unknown as Pick<Anthropic, "messages">;
}

async function echoToolbox() {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  server.registerTool("get_ticket", { description: "x", inputSchema: { ticket_id: z.string() } }, async ({ ticket_id }: { ticket_id: string }) => ok(`ticket ${ticket_id}`));
  return McpToolbox.connect([server]);
}

test("the agent streams text deltas and reports tool calls as they start and finish", async () => {
  const toolbox = await echoToolbox();
  try {
    const calls = { streamed: 0 };
    const client = fakeClient([
      [{ type: "text", text: "Let me look.", citations: null }, { type: "tool_use", id: "tu1", name: "get_ticket", input: { ticket_id: "7" } }],
      [{ type: "text", text: "Ticket 7 is a bug.", citations: null }],
    ] as Array<Anthropic.Messages.ContentBlock[]>, calls);
    let streamed = "";
    const steps: string[] = [];
    const result = await runAgent({
      system: "s", model: "claude-test", messages: [{ role: "user", content: "7" }], toolbox, maxSteps: 4, client,
      onTextDelta: (text) => { streamed += text; },
      onToolStart: (id, name) => { steps.push(`start ${id} ${name}`); },
      onToolCall: (name, _input, outcome, id) => { steps.push(`done ${id} ${name} ${outcome.text}`); },
    });
    assert.equal(streamed, "Let me look.\n\nTicket 7 is a bug.");
    assert.deepEqual(steps, ["start tu1 get_ticket", "done tu1 get_ticket ticket 7"]);
    assert.equal(result.final_text, "Ticket 7 is a bug.");
    assert.deepEqual(result.usage, { input_tokens: 20, output_tokens: 10 });
    assert.equal(calls.streamed, 2);

    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      runAgent({ system: "s", model: "claude-test", messages: [{ role: "user", content: "7" }], toolbox, maxSteps: 4, client: fakeClient([], calls), onTextDelta: () => undefined, signal: aborted.signal }),
      AgentStopped,
    );
  } finally {
    await toolbox.close();
  }
});
