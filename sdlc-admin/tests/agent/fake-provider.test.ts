import assert from "node:assert/strict";
import test from "node:test";
import { FakeProvider, selectProvider, useFakeProvider } from "../../src/agent/providers/index.js";
import type { ModelTurn } from "../../src/agent/providers/index.js";

const tool = { name: "start_fix", description: "Start a fix", input_schema: { type: "object" as const, properties: {} } };

function turn(overrides: Partial<ModelTurn>): ModelTurn {
  return { model: "echo", system: "system", messages: [], tools: [tool], maxTokens: 1000, ...overrides };
}

test("the fake provider streams a deterministic echo of the last user message", async () => {
  const deltas: string[] = [];
  const response = await new FakeProvider(0).stream(turn({
    messages: [{ role: "user", content: "hello there" }],
    onTextDelta: (text) => deltas.push(text),
  }));
  assert.deepEqual(response.content, [{ type: "text", text: "Echo: hello there" }]);
  assert.equal(response.stop_reason, "end_turn");
  assert.ok(deltas.length > 1);
  assert.equal(deltas.join(""), "Echo: hello there");
});

test("the fake provider calls a tool on request and then reports its result", async () => {
  const provider = new FakeProvider(0);
  const first = await provider.stream(turn({
    messages: [{ role: "user", content: 'Please [[tool:start_fix {"project_name":"Demo","ticket_id":"7"}]]' }],
  }));
  assert.equal(first.stop_reason, "tool_use");
  assert.deepEqual(first.content, [{ type: "tool_use", id: "fake_tool_1", name: "start_fix", input: { project_name: "Demo", ticket_id: "7" } }]);

  const second = await provider.stream(turn({
    messages: [
      { role: "user", content: "go" },
      { role: "assistant", content: [{ type: "tool_use", id: "fake_tool_1", name: "start_fix", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "fake_tool_1", content: [{ type: "text", text: '{"run_id":"r1"}' }] }] },
    ],
  }));
  assert.deepEqual(second.content, [{ type: "text", text: 'Tool start_fix finished: {"run_id":"r1"}' }]);

  const unknown = await provider.stream(turn({ messages: [{ role: "user", content: "[[tool:drop_tables]]" }] }));
  assert.deepEqual(unknown.content, [{ type: "text", text: "Tool drop_tables is not available." }]);
});

test("the fake provider is selected by AGENT_PROVIDER=fake or a fake: model id, never in production", () => {
  assert.equal(useFakeProvider("claude-opus-5", {}, "development"), false);
  assert.equal(useFakeProvider("claude-opus-5", { AGENT_PROVIDER: "fake" }, "development"), true);
  assert.equal(useFakeProvider("fake:echo", {}, "staging"), true);
  assert.throws(() => useFakeProvider("fake:echo", {}, "production"), /not available in production/);
  assert.throws(() => useFakeProvider("claude-opus-5", { AGENT_PROVIDER: "fake", NODE_ENV: "production" }, "development"), /not available in production/);

  const selected = selectProvider("fake:echo");
  assert.equal(selected.provider.id, "fake");
  assert.equal(selected.model, "echo");
});
