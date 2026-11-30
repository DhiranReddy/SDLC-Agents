import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import type { SandboxDriver } from "../../src/sandbox/base.js";
import { RunWorkspace } from "../../src/runs/workspace.js";
import { detectToolchain } from "../../src/toolchain.js";
import { controlServer, workspaceServer } from "../../src/agent/servers/fix.js";
import { platformServer } from "../../src/agent/servers/platform.js";
import { McpToolbox } from "../../src/agent/toolbox.js";

const execFile = promisify(execFileCallback);

test("the platform MCP server covers setup, tickets, fixes and notifications, and enforces roles inside tools", async () => {
  const viewer = { id: "u1", org_id: "o1", email: "v@example.com", name: "V", role: "viewer" as const, session_id: "s1" };
  const toolbox = await McpToolbox.connect([platformServer({ user: viewer, session_id: null })]);
  try {
    assert.deepEqual(toolbox.tools.map((tool) => tool.name).sort(), [
      "add_notification_channel", "cancel_fix", "connect_account", "connect_ticket_system", "get_project", "get_run_status",
      "get_ticket", "list_connections", "list_my_runs", "list_notification_channels", "list_projects", "list_repositories",
      "onboard_project", "propose_plan", "raise_pull_request", "start_fix", "test_notification_channel",
    ]);
    for (const [tool, args] of [
      ["onboard_project", { project_name: "x", provider: "github", repository_url: "https://github.com/a/b", branches: ["dev"] }],
      ["start_fix", { project_name: "x", ticket_id: "1" }],
      ["add_notification_channel", { kind: "slack", name: "x", target: "https://hooks.slack.com/x" }],
    ] as const) {
      const result = await toolbox.call(tool, args);
      assert.ok(result.is_error && /roles/.test(result.text), `${tool} must be refused for a viewer: ${result.text}`);
    }
  } finally {
    await toolbox.close();
  }
});

test("the agent edits code only through MCP tools, within the repository and outside protected paths", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-mcp-test-"));
  try {
    await execFile("git", ["init", "-q", "-b", "dev"], { cwd: root });
    await writeFile(path.join(root, "calc.py"), "def add(a, b):\n    return a - b\n");
    await writeFile(path.join(root, ".env"), "SECRET=1\n");
    await execFile("git", ["add", "-A"], { cwd: root });
    await execFile("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"], { cwd: root });

    const workspace = new RunWorkspace(root, detectToolchain(["calc.py"]), ["**/.env", ".env"], "run-1", {} as SandboxDriver);
    const toolbox = await McpToolbox.connect([workspaceServer(workspace), controlServer(workspace)]);
    try {
      assert.ok(toolbox.tools.some((tool) => tool.name === "edit_file" && tool.input_schema.type === "object"));

      const submittedEarly = await toolbox.call("submit_fix", { root_cause: "x", summary: "x", acceptance_criteria: [], regression_tests: [], test_instructions: "x" });
      assert.ok(submittedEarly.is_error, "nothing to submit before any change");

      const read = await toolbox.call("read_file", { path: "calc.py" });
      assert.match(read.text, /1 {2}def add/);
      const found = await toolbox.call("search_code", { pattern: "return a - b" });
      assert.match(found.text, /calc\.py:2:/);

      const edited = await toolbox.call("edit_file", { path: "calc.py", old_text: "return a - b", new_text: "return a + b" });
      assert.ok(!edited.is_error, edited.text);
      assert.match(await readFile(path.join(root, "calc.py"), "utf8"), /a \+ b/);

      for (const [tool, args] of [
        ["write_file", { path: "../outside.txt", content: "x" }],
        ["write_file", { path: ".git/config", content: "x" }],
        ["write_file", { path: ".env", content: "x" }],
        ["edit_file", { path: "calc.py", old_text: "not there", new_text: "y" }],
      ] as const) {
        const result = await toolbox.call(tool, args);
        assert.ok(result.is_error, `${tool} ${JSON.stringify(args)} should be refused`);
      }

      const diff = await toolbox.call("show_diff", {});
      assert.match(diff.text, /\+    return a \+ b/);
      const submitted = await toolbox.call("submit_fix", { root_cause: "sign", summary: "fix", acceptance_criteria: [], regression_tests: [], test_instructions: "run" });
      assert.ok(!submitted.is_error, submitted.text);
    } finally {
      await toolbox.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
