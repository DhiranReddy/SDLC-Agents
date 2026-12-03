import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { runAgent } from "../../src/agent/loop.js";
import type { ModelProvider, ModelResponse } from "../../src/agent/providers/index.js";
import { McpToolbox, ok } from "../../src/agent/toolbox.js";
import { RunGuard, RunLimitExceeded } from "../../src/runs/guardrails.js";
import { settings } from "../../src/config.js";

/** A model that never finishes: every reply asks for two more tool calls. */
function busyProvider(tokensPerCall = 10): ModelProvider & { calls: number } {
  return {
    id: "anthropic",
    calls: 0,
    async stream(): Promise<ModelResponse> {
      this.calls += 1;
      return {
        content: [
          { type: "tool_use", id: `a${this.calls}`, name: "ping", input: {} },
          { type: "tool_use", id: `b${this.calls}`, name: "ping", input: {} },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: tokensPerCall, output_tokens: 0 },
      };
    },
  };
}

async function pingToolbox(counter: { runs: number }) {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  server.registerTool("ping", { description: "Ping" }, async () => {
    counter.runs += 1;
    return ok("pong");
  });
  return McpToolbox.connect([server]);
}

test("the tool-call cap is shared across loops and ends the run with max_tool_calls", async () => {
  const counter = { runs: 0 };
  const toolbox = await pingToolbox(counter);
  try {
    const guard = new RunGuard({ maxTokens: 1_000_000, maxWallSeconds: 60, maxToolCalls: 3 });
    const messages: Parameters<typeof runAgent>[0]["messages"] = [{ role: "user", content: "go" }];
    const first = await runAgent({ system: "s", provider: busyProvider(), messages, toolbox, maxSteps: 1, maxToolCalls: 3, toolCalls: guard.toolCalls });
    assert.equal(first.stop, "max_steps");
    const second = await runAgent({ system: "s", provider: busyProvider(), messages, toolbox, maxSteps: 10, maxToolCalls: 3, toolCalls: guard.toolCalls });
    assert.equal(second.stop, "max_tool_calls");
    assert.equal(counter.runs, 3);
    assert.equal(guard.toolCalls.count, 3);
    // The skipped call still gets a result so the conversation stays valid.
    const last = messages.at(-1)!;
    assert.ok(Array.isArray(last.content) && last.content.some((block) => block.type === "tool_result" && block.is_error));

    const failure = guard.limitFor(second.stop);
    assert.ok(failure instanceof RunLimitExceeded);
    assert.equal(failure.limit, "tool_calls");
    assert.match(failure.message, /limit of 3 tool calls per run \(run\.max_tool_calls\)/);
  } finally {
    await toolbox.close();
  }
});

test("the token cap stops the loop and explains how many tokens were used", async () => {
  const toolbox = await pingToolbox({ runs: 0 });
  try {
    const guard = new RunGuard({ maxTokens: 1_000, maxWallSeconds: 60, maxToolCalls: 100 });
    const provider = busyProvider(600);
    const result = await runAgent({ system: "s", provider, messages: [{ role: "user", content: "go" }], toolbox, maxSteps: 10, maxTokens: 1_000, usage: guard.usage });
    assert.equal(result.stop, "max_tokens");
    assert.equal(provider.calls, 2);
    assert.match(guard.limitFor(result.stop)!.message, /used 1,200 tokens, over the limit of 1,000 tokens per run \(run\.max_tokens\)/);
    assert.equal(guard.limitFor("end_turn"), null);
  } finally {
    await toolbox.close();
  }
});

test("the wall-time cap fails the run from shouldStop with a clear reason", async () => {
  const toolbox = await pingToolbox({ runs: 0 });
  try {
    const guard = new RunGuard({ maxTokens: 1_000, maxWallSeconds: 1800, maxToolCalls: 100 }, Date.now() - 1801 * 1000);
    await assert.rejects(
      runAgent({ system: "s", provider: busyProvider(), messages: [{ role: "user", content: "go" }], toolbox, maxSteps: 10, shouldStop: async () => {
        guard.checkTime();
        return false;
      } }),
      (error: unknown) => error instanceof RunLimitExceeded && error.limit === "wall_time" && /time limit of 30 minutes per run/.test(error.message),
    );
  } finally {
    await toolbox.close();
  }
});

test("edit recovery counts survive reads and path aliases, but reset after successful same-file mutations", () => {
  const guard = new RunGuard();
  guard.recordToolResult("edit_file", { path: "src/login.html" }, true);
  guard.recordToolResult("read_file", { path: "src/login.html" }, false);
  guard.recordToolResult("write_file", { path: "other.html" }, false);
  guard.recordToolResult("replace_lines", { path: ".\\src\\login.html" }, true);
  assert.throws(() => guard.recordToolResult("edit_file", { path: "src/login.html" }, true),
    (error: unknown) => error instanceof RunLimitExceeded && error.limit === "edit_failures" && /3 failed edits/.test(error.message));

  guard.recordToolResult("replace_lines", { path: "src/login.html" }, false);
  guard.recordToolResult("edit_file", { path: "src/login.html" }, true);
  guard.recordToolResult("edit_file", { path: "src/login.html" }, true);
  guard.recordToolResult("write_file", { path: "src/login.html" }, false);
  assert.doesNotThrow(() => guard.recordToolResult("edit_file", { path: "src/login.html" }, true));
});

test("SDK-managed tools preserve successful stop tools and do not execute later writes", async () => {
  const counter = { runs: 0 };
  const toolbox = await pingToolbox(counter);
  try {
    const messages: Parameters<typeof runAgent>[0]["messages"] = [{ role: "user", content: "go" }];
    const provider: ModelProvider = {
      id: "copilot",
      async stream(turn) {
        await turn.callTool!("ping", { summary: "done" });
        const late = await turn.callTool!("ping", {});
        assert.ok(late.is_error);
        return { content: [{ type: "text", text: "Submitted." }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 2 } };
      },
    };
    const result = await runAgent({ system: "s", provider, messages, toolbox, maxSteps: 3, stopTools: ["ping"] });
    assert.equal(result.stop, "tool");
    assert.equal(result.stop_tool?.name, "ping");
    assert.deepEqual(result.stop_tool?.input, { summary: "done" });
    assert.equal(counter.runs, 1);
    assert.ok(messages.some((message) => Array.isArray(message.content) && message.content.some((block) => block.type === "tool_result")));
  } finally {
    await toolbox.close();
  }
});

test("SDK-managed tool limits and cancellation are checked between tools", async () => {
  const counter = { runs: 0 };
  const toolbox = await pingToolbox(counter);
  try {
    const provider: ModelProvider = {
      id: "copilot",
      async stream(turn) {
        await turn.callTool!("ping", {});
        assert.equal((await turn.callTool!("ping", {})).is_error, true);
        return { content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
      },
    };
    const result = await runAgent({ system: "s", provider, messages: [], toolbox, maxSteps: 3, maxToolCalls: 1 });
    assert.equal(result.stop, "max_tool_calls");
    assert.equal(counter.runs, 1);
    await assert.rejects(runAgent({
      system: "s", provider, messages: [], toolbox, maxSteps: 3,
      shouldStop: async () => counter.runs > 0,
    }), /stopped/);
    assert.equal(counter.runs, 1);
  } finally {
    await toolbox.close();
  }
});

test("local sandbox tool timeouts cover the run budget and in-flight calls can be aborted", async (t) => {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  server.registerTool("run_checks", { description: "A sandbox check" }, async () => ok("passed"));
  server.registerTool("run_command", { description: "A slow sandbox command" }, async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return ok("late result");
  });
  const originalCall = Client.prototype.callTool;
  const timeouts: number[] = [];
  t.mock.method(Client.prototype, "callTool", async function (this: Client, ...args: Parameters<Client["callTool"]>) {
    timeouts.push(args[2]?.timeout ?? 0);
    return originalCall.apply(this, args);
  });
  const toolbox = await McpToolbox.connect([server]);
  try {
    assert.equal((await toolbox.call("run_checks", {})).is_error, false);
    assert.ok(timeouts[0] > settings.RUN_MAX_WALL_SECONDS * 1000, "MCP must not cut off checks before the run deadline");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20);
    try {
      assert.equal((await toolbox.call("run_command", {}, controller.signal)).is_error, true);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await toolbox.close();
  }
});
