import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runAgent } from "../../src/agent/loop.js";
import { AnthropicProvider, AzureOpenAIProvider, CopilotProvider, parseModelId, selectProvider, type FetchLike, type MessageParam } from "../../src/agent/providers/index.js";
import { azureDeployments, readCompletionStream, toChatMessages, toChatTools } from "../../src/agent/providers/azure-openai.js";
import { huggingFaceConfig, huggingFaceModels, OpenAICompatibleProvider, openAICompatibleConfig, openAICompatibleModels } from "../../src/agent/providers/openai-compatible.js";
import { chatModels, modelLabel } from "../../src/chat/options.js";
import { McpToolbox, ok } from "../../src/agent/toolbox.js";
import { loadSettings, secretsToEnv } from "../../src/config.js";
import { AppError } from "../../src/errors.js";

const config = { endpoint: "https://res.openai.azure.com/", apiKey: "key", apiVersion: "2024-10-21" };

function sse(chunks: unknown[], { split = 7, done = true } = {}): ReadableStream<Uint8Array> {
  const text = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : "");
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let index = 0; index < bytes.length; index += split) controller.enqueue(bytes.slice(index, index + split));
      controller.close();
    },
  });
}

function fakeFetch(responses: Array<() => Response>, requests: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }>): FetchLike {
  return async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) as Record<string, unknown>, headers: init.headers });
    return responses.shift()!();
  };
}

test("model ids select the provider: plain ids are Anthropic, azure:<deployment> is Azure OpenAI", () => {
  assert.deepEqual(parseModelId("claude-opus-5"), { provider: "anthropic", model: "claude-opus-5" });
  assert.deepEqual(parseModelId("azure:gpt-4o"), { provider: "azure_openai", model: "gpt-4o" });
  assert.deepEqual(parseModelId("copilot:gpt-4.1"), { provider: "copilot", model: "gpt-4.1" });
  assert.ok(selectProvider("claude-opus-5").provider instanceof AnthropicProvider);
  const azure = selectProvider("azure:gpt-4o");
  assert.ok(azure.provider instanceof AzureOpenAIProvider);
  assert.equal(azure.model, "gpt-4o");
  assert.throws(() => selectProvider("copilot:gpt-4.1"), /Connect GitHub Copilot/);
  const copilot = selectProvider("copilot:gpt-4.1", { copilotToken: "test-token" });
  assert.ok(copilot.provider instanceof CopilotProvider);
  assert.equal(copilot.model, "gpt-4.1");
  assert.deepEqual(parseModelId("hf:org/model:fastest"), { provider: "huggingface", model: "org/model:fastest" });
  const huggingface = selectProvider("hf:org/model");
  assert.ok(huggingface.provider instanceof OpenAICompatibleProvider);
  assert.equal(huggingface.provider.id, "huggingface");
  assert.equal(huggingface.model, "org/model");
});

test("Azure OpenAI is offered only when endpoint, key and deployments are set; yaml lists become csv", () => {
  const base = { AZURE_OPENAI_ENDPOINT: "https://res.openai.azure.com", AZURE_OPENAI_API_KEY: "k", AZURE_OPENAI_DEPLOYMENTS: "gpt-4o, gpt-4o-mini" };
  assert.deepEqual(azureDeployments(loadSettings(base)), ["gpt-4o", "gpt-4o-mini"]);
  assert.deepEqual(azureDeployments(loadSettings({ ...base, AZURE_OPENAI_API_KEY: undefined })), []);
  assert.deepEqual(azureDeployments(loadSettings({ ...base, AZURE_OPENAI_DEPLOYMENTS: "" })), []);
  assert.equal(loadSettings({}).AZURE_OPENAI_API_VERSION, "2024-10-21");
  assert.equal(secretsToEnv({ azure_openai: { deployments: ["gpt-4o", "o3-mini"] } }).AZURE_OPENAI_DEPLOYMENTS, "gpt-4o,o3-mini");
});

test("the Anthropic conversation translates to Chat Completions messages and tools", () => {
  const messages: MessageParam[] = [
    { role: "user", content: [{ type: "text", text: "Fix BUG-1" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }] },
    { role: "assistant", content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "t1", name: "read_file", input: { path: "a.ts" } }, { type: "tool_use", id: "t2", name: "screenshot", input: {} }] },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "1  code" }] },
        { type: "tool_result", tool_use_id: "t2", is_error: true, content: [{ type: "text", text: "partial" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBB" } }] },
      ],
    },
    { role: "assistant", content: "Done." },
    { role: "user", content: "thanks" },
  ];
  assert.deepEqual(toChatMessages("sys", messages), [
    { role: "system", content: "sys" },
    { role: "user", content: [{ type: "text", text: "Fix BUG-1" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] },
    {
      role: "assistant",
      content: "Looking.",
      tool_calls: [
        { id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"a.ts"}' } },
        { id: "t2", type: "function", function: { name: "screenshot", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "t1", content: "1  code" },
    { role: "tool", tool_call_id: "t2", content: "Error: partial\n[1 image(s) attached in the next message]" },
    { role: "user", content: [{ type: "text", text: "Image(s) returned by tool call t2:" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBB" } }] },
    { role: "assistant", content: "Done." },
    { role: "user", content: "thanks" },
  ]);
  assert.deepEqual(toChatTools([{ name: "read_file", description: "Read", input_schema: { type: "object", properties: { path: { type: "string" } } } }]), [
    { type: "function", function: { name: "read_file", description: "Read", parameters: { type: "object", properties: { path: { type: "string" } } } } },
  ]);
});

test("the SSE stream assembles text deltas, chunked tool-call arguments and usage", async () => {
  const deltas: string[] = [];
  let blocks = 0;
  const response = await readCompletionStream(sse([
    { choices: [{ index: 0, delta: { role: "assistant", content: "" } }] },
    { choices: [{ index: 0, delta: { content: "Let me " } }] },
    { choices: [{ index: 0, delta: { content: "check." } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "read_file", arguments: "" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "search_code", arguments: '{"pat' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }, { index: 1, function: { arguments: 'tern":"x"}' } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } },
  ]), { onTextDelta: (text) => deltas.push(text), onTextBlock: () => blocks++ });
  assert.equal(deltas.join(""), "Let me check.");
  assert.equal(blocks, 1);
  assert.deepEqual(response, {
    content: [
      { type: "text", text: "Let me check." },
      { type: "tool_use", id: "call_a", name: "read_file", input: { path: "a.ts" } },
      { type: "tool_use", id: "call_b", name: "search_code", input: { pattern: "x" } },
    ],
    stop_reason: "tool_use",
    usage: { input_tokens: 120, output_tokens: 30 },
  });

  const truncated = await readCompletionStream(sse([{ choices: [{ index: 0, delta: { content: "abc" }, finish_reason: "length" }] }], { done: false }), {});
  assert.equal(truncated.stop_reason, "max_tokens");
  assert.deepEqual(truncated.content, [{ type: "text", text: "abc" }]);
});

test("Azure OpenAI HTTP errors become clear AppErrors", async () => {
  const cases: Array<[Response, number, RegExp]> = [
    [new Response(JSON.stringify({ error: { message: "Access denied" } }), { status: 401 }), 502, /rejected the credentials \(401\).*Access denied/],
    [new Response("", { status: 429, headers: { "retry-after": "12" } }), 429, /rate limit reached; try again in 12 seconds/],
    [new Response("boom", { status: 503 }), 502, /unavailable \(503\)/],
    [new Response(JSON.stringify({ error: { message: "DeploymentNotFound" } }), { status: 404 }), 502, /deployment "gpt-4o" was not found/],
  ];
  for (const [response, status, message] of cases) {
    const provider = new AzureOpenAIProvider(config, async () => response);
    await assert.rejects(provider.stream({ model: "gpt-4o", system: "s", messages: [], tools: [], maxTokens: 10 }), (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.statusCode, status);
      assert.match(error.message, message);
      return true;
    });
  }
  const network = new AzureOpenAIProvider(config, async () => { throw new TypeError("fetch failed"); });
  await assert.rejects(network.stream({ model: "gpt-4o", system: "s", messages: [], tools: [], maxTokens: 10 }), /request failed \(network\): fetch failed/);
  await assert.rejects(new AzureOpenAIProvider(null).stream({ model: "gpt-4o", system: "s", messages: [], tools: [], maxTokens: 10 }), /azure_openai.* not configured/);
});

test("runAgent drives an Azure OpenAI deployment through tool calls with streaming", async () => {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  server.registerTool("get_ticket", { description: "Read a ticket", inputSchema: { ticket_id: z.string() } }, async ({ ticket_id }: { ticket_id: string }) => ok(`ticket ${ticket_id}`));
  const toolbox = await McpToolbox.connect([server]);
  try {
    const requests: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
    const fetch = fakeFetch([
      () => new Response(sse([
        { choices: [{ index: 0, delta: { content: "Reading." } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "get_ticket", arguments: '{"ticket_id":"7"}' } }] }, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
      ])),
      () => new Response(sse([
        { choices: [{ index: 0, delta: { content: "Ticket 7 is a bug." }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 6 } },
      ])),
    ], requests);
    let streamed = "";
    const messages: MessageParam[] = [{ role: "user", content: "7" }];
    const provider = new AzureOpenAIProvider(config, fetch);
    const result = await runAgent({ system: "sys", model: "gpt-4o", provider, messages, toolbox, maxSteps: 4, onTextDelta: (text) => { streamed += text; } });

    assert.equal(result.final_text, "Ticket 7 is a bug.");
    assert.equal(streamed, "Reading.\n\nTicket 7 is a bug.");
    assert.deepEqual(result.usage, { input_tokens: 30, output_tokens: 11 });
    assert.equal(requests[0].url, "https://res.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21");
    assert.equal(requests[0].headers["api-key"], "key");
    assert.equal(requests[0].body.stream, true);
    assert.deepEqual(requests[0].body.stream_options, { include_usage: true });
    assert.equal((requests[0].body.tools as Array<{ function: { name: string } }>)[0].function.name, "get_ticket");
    assert.deepEqual((requests[1].body.messages as unknown[]).slice(2), [
      { role: "assistant", content: "Reading.", tool_calls: [{ id: "call_1", type: "function", function: { name: "get_ticket", arguments: '{"ticket_id":"7"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "ticket 7" },
    ]);
    assert.deepEqual(messages[1], { role: "assistant", content: [{ type: "text", text: "Reading." }, { type: "tool_use", id: "call_1", name: "get_ticket", input: { ticket_id: "7" } }] });
  } finally {
    await toolbox.close();
  }
});

test("oc:<model> ids select the OpenAI-compatible provider, offered only when base_url, key and models are set", () => {
  assert.deepEqual(parseModelId("oc:nvidia/nemotron-x"), { provider: "openai_compatible", model: "nvidia/nemotron-x" });
  assert.ok(selectProvider("oc:nvidia/nemotron-x").provider instanceof OpenAICompatibleProvider);
  const base = { OPENAI_COMPATIBLE_BASE_URL: "https://integrate.api.nvidia.com/v1", OPENAI_COMPATIBLE_API_KEY: "nvapi-x", OPENAI_COMPATIBLE_MODELS: "nvidia/nemotron-x" };
  assert.deepEqual(openAICompatibleModels(loadSettings(base)), ["nvidia/nemotron-x"]);
  assert.deepEqual(openAICompatibleModels(loadSettings({ ...base, OPENAI_COMPATIBLE_API_KEY: undefined })), []);
  assert.equal(modelLabel("oc:nvidia/nemotron-x", "NVIDIA"), "nemotron-x (NVIDIA)");
  const models = chatModels("oc:nvidia/nemotron-x", ["oc:sneaky"], [], ["nvidia/nemotron-x"], [], []);
  assert.deepEqual(models.map(({ id, is_default, provider }) => [id, is_default, provider]), [["oc:nvidia/nemotron-x", true, "openai_compatible"]]);
});

test("Hugging Face models are independently configured and offered beside NVIDIA models", () => {
  const hf = loadSettings({
    HUGGINGFACE_API_KEY: "hf-test-token",
    HUGGINGFACE_MODELS: "org/model-a, org/model-b:fastest",
  });
  assert.deepEqual(huggingFaceModels(hf), ["org/model-a", "org/model-b:fastest"]);
  assert.deepEqual(huggingFaceModels(loadSettings({ HUGGINGFACE_MODELS: "org/model-a" })), []);
  assert.deepEqual(huggingFaceConfig(hf), {
    name: "Hugging Face",
    baseUrl: "https://router.huggingface.co/v1",
    apiKey: "hf-test-token",
    settingsPrefix: "huggingface",
  });

  const models = chatModels(
    "oc:nvidia/nemotron-x",
    [],
    [],
    ["nvidia/nemotron-x"],
    [],
    ["org/model-a", "org/model-b:fastest"],
  );
  assert.deepEqual(models.map(({ id, is_default, provider }) => [id, is_default, provider]), [
    ["oc:nvidia/nemotron-x", true, "openai_compatible"],
    ["hf:org/model-a", false, "huggingface"],
    ["hf:org/model-b:fastest", false, "huggingface"],
  ]);
  assert.equal(modelLabel("hf:org/model-a"), "model-a (Hugging Face)");
});

test("Hugging Face model selection routes to its own endpoint and token", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
  const provider = new OpenAICompatibleProvider(
    huggingFaceConfig(loadSettings({
      HUGGINGFACE_API_KEY: "hf-test-token",
      HUGGINGFACE_BASE_URL: "https://router.huggingface.co/v1/",
    })),
    fakeFetch([() => new Response(sse([{ choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: "stop" }] }]), { status: 200 })], requests),
    undefined,
    "huggingface",
  );
  await provider.stream({
    model: "org/model:fastest",
    system: "sys",
    messages: [{ role: "user", content: "hello" }],
    tools: [],
    maxTokens: 50,
  });
  assert.equal(requests[0].url, "https://router.huggingface.co/v1/chat/completions");
  assert.equal(requests[0].headers.authorization, "Bearer hf-test-token");
  assert.equal(requests[0].body.model, "org/model:fastest");
});

test("NVIDIA chat-template flags from config are sent with tool-call requests", async () => {
  const settings = loadSettings(secretsToEnv({
    openai_compatible: {
      name: "NVIDIA",
      base_url: "https://integrate.api.nvidia.com/v1",
      api_key: "nvapi-test",
      models: ["nvidia/nemotron-3-ultra-550b-a55b"],
      enable_thinking: true,
      force_nonempty_content: true,
    },
  }));
  const providerConfig = openAICompatibleConfig(settings);
  assert.deepEqual(providerConfig?.chatTemplateKwargs, { enable_thinking: true, force_nonempty_content: true });

  const requests: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
  const provider = new OpenAICompatibleProvider(
    providerConfig,
    fakeFetch([() => new Response(sse([{ choices: [{ index: 0, delta: { content: "Done" }, finish_reason: "stop" }] }]), { status: 200 })], requests),
  );
  await provider.stream({
    model: "nvidia/nemotron-3-ultra-550b-a55b",
    system: "sys",
    messages: [{ role: "user", content: "hello" }],
    tools: [{ name: "get_ticket", description: "Read a ticket", input_schema: { type: "object", properties: { id: { type: "string" } } } }],
    maxTokens: 100,
  });
  assert.deepEqual(requests[0].body.chat_template_kwargs, { enable_thinking: true, force_nonempty_content: true });
});

test("the OpenAI-compatible provider sends the configured sampling settings with a bearer key and retries rate limits", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
  const waits: number[] = [];
  const provider = new OpenAICompatibleProvider(
    { name: "NVIDIA", baseUrl: "https://integrate.api.nvidia.com/v1/", apiKey: "nvapi-key", temperature: 1, topP: 0.95 },
    fakeFetch([
      () => new Response("slow down", { status: 429, headers: { "retry-after": "3" } }),
      () => new Response(sse([{ choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: "stop" }] }]), { status: 200 }),
    ], requests),
    async (ms) => { waits.push(ms); },
  );
  const response = await provider.stream({ model: "nvidia/nemotron-x", system: "sys", messages: [{ role: "user", content: "hello" }], tools: [], maxTokens: 50 });

  assert.deepEqual(response.content, [{ type: "text", text: "Hi" }]);
  assert.deepEqual(waits, [3000]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://integrate.api.nvidia.com/v1/chat/completions");
  assert.equal(requests[0].headers.authorization, "Bearer nvapi-key");
  assert.deepEqual([requests[0].body.model, requests[0].body.temperature, requests[0].body.top_p, requests[0].body.max_tokens], ["nvidia/nemotron-x", 1, 0.95, 50]);

  const unauthorized = new OpenAICompatibleProvider({ name: "NVIDIA", baseUrl: "https://x/v1", apiKey: "bad" }, async () => new Response("{}", { status: 401 }));
  await assert.rejects(unauthorized.stream({ model: "m", system: "s", messages: [], tools: [], maxTokens: 10 }), /NVIDIA rejected the API key.*openai_compatible.api_key/);
  await assert.rejects(new OpenAICompatibleProvider(null).stream({ model: "m", system: "s", messages: [], tools: [], maxTokens: 10 }), /openai_compatible.* not configured/);
});
