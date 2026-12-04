import assert from "node:assert/strict";
import test from "node:test";
import { platformServer } from "../../src/agent/servers/platform.js";
import { McpToolbox } from "../../src/agent/toolbox.js";
import { chatModels, modelLabel, resolveChatOptions, TOOL_GROUPS } from "../../src/chat/options.js";
import type { AuthenticatedUser } from "../../src/models.js";

test("model labels are readable", () => {
  assert.equal(modelLabel("claude-opus-5"), "Claude Opus 5");
  assert.equal(modelLabel("claude-sonnet-4-5"), "Claude Sonnet 4.5");
  assert.equal(modelLabel("azure:gpt-4o"), "GPT-4o (Azure)");
  assert.equal(modelLabel("azure:gpt-4o-mini"), "GPT-4o Mini (Azure)");
  assert.equal(modelLabel("azure:gpt-35-turbo"), "GPT-3.5 Turbo (Azure)");
  assert.equal(modelLabel("azure:o3-mini"), "o3 Mini (Azure)");
});

test("chat offers the default model first and ignores duplicates", () => {
  assert.deepEqual(chatModels("claude-opus-5", ["claude-sonnet-5", "claude-opus-5", " "], [], []).map(({ id, is_default, provider }) => [id, is_default, provider]), [
    ["claude-opus-5", true, "anthropic"],
    ["claude-sonnet-5", false, "anthropic"],
  ]);
});

test("Copilot models are namespaced and included in the provider catalog", () => {
  const models = chatModels("claude-opus-5", [], [], [], [{ id: "gpt-4.1", label: "GPT-4.1" }]);
  assert.deepEqual(models.map(({ id, label, provider }) => [id, label, provider]), [
    ["claude-opus-5", "Claude Opus 5", "anthropic"],
    ["copilot:gpt-4.1", "GPT-4.1 (GitHub Copilot)", "copilot"],
  ]);
  assert.equal(resolveChatOptions({ model: "copilot:gpt-4.1" }, models).model, "copilot:gpt-4.1");
});

test("Azure OpenAI deployments are listed after the Anthropic models with namespaced ids", () => {
  assert.deepEqual(chatModels("claude-opus-5", ["azure:sneaky"], ["gpt-4o", " ", "gpt-4o"], []), [
    { id: "claude-opus-5", label: "Claude Opus 5", is_default: true, provider: "anthropic" },
    { id: "azure:gpt-4o", label: "GPT-4o (Azure)", is_default: false, provider: "azure_openai" },
  ]);
  const models = chatModels("claude-opus-5", [], ["gpt-4o"], []);
  assert.equal(resolveChatOptions({ model: "azure:gpt-4o" }, models).model, "azure:gpt-4o");
  assert.throws(() => resolveChatOptions({ model: "azure:gpt-5" }, models), /not available/);
  assert.equal(chatModels("azure:gpt-4o", [], ["gpt-4o"], []).filter((model) => model.is_default).length, 1);
});

test("legacy Hugging Face defaults and extra models are excluded after provider removal", () => {
  const models = chatModels("hf:org/old-model", ["hf:org/old-model", "claude-sonnet-5"], [], ["nvidia/nemotron-x"]);
  assert.equal(models.some((model) => model.id.startsWith("hf:")), false);
  assert.equal(models.some((model) => model.id === "claude-sonnet-5"), true);
  assert.deepEqual(models.find((model) => model.is_default), {
    id: "oc:nvidia/nemotron-x",
    label: "nemotron-x (NVIDIA)",
    is_default: true,
    provider: "openai_compatible",
  });
});

test("chat options accept only offered models and known tool groups", () => {
  const models = chatModels("claude-opus-5", ["claude-sonnet-5"], [], []);
  assert.equal(resolveChatOptions({}, models).model, "claude-opus-5");
  assert.equal(resolveChatOptions({}, models).allowed_tools, null);
  assert.equal(resolveChatOptions({ model: "claude-sonnet-5" }, models).model, "claude-sonnet-5");
  assert.throws(() => resolveChatOptions({ model: "gpt-x" }, models), /not available/);
  assert.throws(() => resolveChatOptions({ tool_groups: ["tickets", "shell"] }, models), /Unknown tool groups: shell/);

  const limited = resolveChatOptions({ tool_groups: ["tickets"] }, models);
  assert.deepEqual([...limited.allowed_tools!], ["get_ticket"]);
  assert.ok(limited.disabled_groups.some((group) => group.id === "fixes"));
});

test("every platform MCP tool belongs to exactly one tool group", async () => {
  const user = { id: "u", org_id: "o", email: "a@b.c", name: null, role: "developer", session_id: "s" } as AuthenticatedUser;
  const toolbox = await McpToolbox.connect([platformServer({ user, session_id: "s" })]);
  try {
    const grouped = TOOL_GROUPS.flatMap((group) => group.tools);
    assert.equal(new Set(grouped).size, grouped.length, "a tool is listed in two groups");
    assert.deepEqual(toolbox.tools.map((tool) => tool.name).sort(), [...grouped].sort());

    toolbox.restrictTo(new Set(["get_ticket"]));
    assert.deepEqual(toolbox.tools.map((tool) => tool.name), ["get_ticket"]);
    assert.equal((await toolbox.call("start_fix", {})).is_error, true);
  } finally {
    await toolbox.close();
  }
});
