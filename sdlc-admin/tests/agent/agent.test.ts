import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import type { SandboxDriver } from "../../src/sandbox/base.js";
import { RunWorkspace, type RunWorkspaceActivity } from "../../src/runs/workspace.js";
import { detectToolchain } from "../../src/toolchain.js";
import { controlServer, sandboxServer, workspaceServer } from "../../src/agent/servers/fix.js";
import { platformServer } from "../../src/agent/servers/platform.js";
import { McpToolbox } from "../../src/agent/toolbox.js";

const execFile = promisify(execFileCallback);

test("the platform MCP server covers setup, tickets, fixes and notifications, and enforces roles inside tools", async () => {
  const viewer = { id: "u1", org_id: "o1", email: "v@example.com", name: "V", role: "contributor" as const, session_id: "s1" };
  const toolbox = await McpToolbox.connect([platformServer({ user: viewer, session_id: null })]);
  try {
    assert.deepEqual(toolbox.tools.map((tool) => tool.name).sort(), [
      "add_notification_channel", "cancel_fix", "close_pull_request", "connect_account", "connect_ticket_system", "get_project", "get_run_status",
      "get_ticket", "list_connections", "list_my_runs", "list_notification_channels", "list_projects", "list_repositories",
      "onboard_project", "propose_plan", "push_prepared_fix", "raise_pull_request", "retry_fix", "start_fix", "test_notification_channel",
    ]);
    const runId = "00000000-0000-4000-8000-000000000001";
    for (const [tool, args] of [
      ["onboard_project", { project_name: "x", provider: "github", repository_url: "https://github.com/a/b", branches: ["dev"] }],
      ["push_prepared_fix", { run_id: runId }],
      ["raise_pull_request", { run_id: runId }],
      ["close_pull_request", { run_id: runId }],
      ["add_notification_channel", { kind: "slack", name: "x", target: "https://hooks.slack.com/x" }],
    ] as const) {
      const result = await toolbox.call(tool, args);
      assert.ok(result.is_error && /you are Contributor/.test(result.text), `${tool} must be refused for a contributor: ${result.text}`);
    }
  } finally {
    await toolbox.close();
  }
});

test("an edit-only workspace never reaches the sandbox driver", async () => {
  const unreachable = { exec: () => { throw new Error("must not run"); }, create: () => { throw new Error("must not run"); } } as unknown as SandboxDriver;
  const workspace = new RunWorkspace(os.tmpdir(), detectToolchain(["package.json"]), [], "run-1", unreachable);
  workspace.editOnly = true;
  const result = await workspace.run("test", "npm test");
  assert.equal(result.status, "skipped");
  assert.match(result.output, /no sandbox is available/);
});

test("sandbox output streams with redaction, and workspace edits are reported as they happen", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-sandbox-stream-test-"));
  const activities: RunWorkspaceActivity[] = [];
  const driver: SandboxDriver = {
    name: "test",
    create: async () => ({ id: "container-1", driver: "test", workdir: "/workspace" }),
    exec: async (_handle, _command, options) => {
      options?.onOutput?.("stdout", `PASS: test completed\n${"x".repeat(9000)}`);
      options?.onOutput?.("stderr", "API_");
      options?.onOutput?.("stderr", "KEY=top");
      options?.onOutput?.("stderr", "secret\n");
      return { exit_code: 0, stdout: `PASS: test completed\n${"x".repeat(9000)}`, stderr: "API_KEY=topsecret\n", duration_seconds: 1, ok: true };
    },
    putDirectory: async () => {},
    getDirectory: async () => {},
    destroy: async () => {},
  };
  const workspace = new RunWorkspace(root, detectToolchain(["package.json"]), [], "run-1", driver, (activity) => {
    activities.push(activity);
  });
  try {
    await workspace.writeText("src/login.ts", "export const login = true;\n");
    await workspace.writeText("src/login.ts", "export const login = false;\n");
    await workspace.deleteFile("src/login.ts");
    const result = await workspace.run("test", "npm test --password=topsecret");

    assert.equal(result.status, "passed");
    assert.equal(result.command, "npm test --password=[REDACTED]");
    const fileChanges = activities.filter((activity): activity is Extract<RunWorkspaceActivity, { type: "file_changed" }> => activity.type === "file_changed");
    assert.deepEqual(fileChanges.map((activity) => [activity.operation, activity.path]), [
      ["created", "src/login.ts"],
      ["updated", "src/login.ts"],
      ["deleted", "src/login.ts"],
    ]);
    const start = activities.find((activity) => activity.type === "command_started");
    assert.equal(start?.type === "command_started" ? start.command : "", "npm test --password=[REDACTED]");
    const output = activities.filter((activity): activity is Extract<RunWorkspaceActivity, { type: "command_output" }> => activity.type === "command_output");
    assert.equal(output.filter((activity) => activity.stream === "stdout").map((activity) => activity.output).join(""), `PASS: test completed\n${"x".repeat(9000)}`);
    assert.equal(output.filter((activity) => activity.stream === "stderr").map((activity) => activity.output).join(""), "API_KEY=[REDACTED]\n");
    assert.ok(output.every((activity) => activity.output.length <= 1_600));
    assert.ok(activities.some((activity) => activity.type === "command_finished" && activity.status === "passed"));
    assert.doesNotMatch(result.output, /topsecret/);
  } finally {
    await workspace.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("sandbox output is capped per run and the timeline records the cap", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-sandbox-output-cap-test-"));
  const activities: RunWorkspaceActivity[] = [];
  const driver: SandboxDriver = {
    name: "test",
    create: async () => ({ id: "container-1", driver: "test", workdir: "/workspace" }),
    exec: async (_handle, _command, options) => {
      options?.onOutput?.("stdout", "x".repeat(90_000));
      return { exit_code: 0, stdout: "", stderr: "", duration_seconds: 1, ok: true };
    },
    putDirectory: async () => {},
    getDirectory: async () => {},
    destroy: async () => {},
  };
  const workspace = new RunWorkspace(root, detectToolchain(["package.json"]), [], "run-1", driver, (activity) => {
    activities.push(activity);
  });
  try {
    await workspace.run("test", "npm test");
    const output = activities.filter((activity): activity is Extract<RunWorkspaceActivity, { type: "command_output" }> => activity.type === "command_output");
    assert.equal(output.map((activity) => activity.output).join("").length, 80_000);
    assert.ok(output.every((activity) => activity.output.length <= 1_600));
    assert.ok(activities.some((activity) => activity.type === "command_output_truncated"));
  } finally {
    await workspace.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("edit_file matches LF snippets in CRLF files and keeps the file's CRLF line endings", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-crlf-test-"));
  try {
    await writeFile(path.join(root, "login.html"), "<form>\r\n  <button disabled>Login</button>\r\n</form>\r\n");
    const workspace = new RunWorkspace(root, detectToolchain(["login.html"]), [], "run-1", {} as SandboxDriver);
    const toolbox = await McpToolbox.connect([workspaceServer(workspace)]);
    try {
      const result = await toolbox.call("edit_file", { path: "login.html", old_text: "<form>\n  <button disabled>", new_text: "<form>\n  <button>" });
      assert.ok(!result.is_error, result.text);
      assert.equal(await readFile(path.join(root, "login.html"), "utf8"), "<form>\r\n  <button>Login</button>\r\n</form>\r\n");
    } finally {
      await toolbox.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("revision-checked line edits recover from mismatches without copying display line numbers", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-line-edit-test-"));
  const workspace = new RunWorkspace(root, detectToolchain(["login.html"]), [], "line-edit", {} as SandboxDriver);
  const toolbox = await McpToolbox.connect([workspaceServer(workspace)]);
  try {
    for (const newline of ["\n", "\r\n", "\r"]) {
      for (const trailing of ["", newline]) {
        const original = ["<form>", "  <button disabled>Login</button>", "</form>"].join(newline) + trailing;
        await writeFile(path.join(root, "login.html"), original);
        const failed = await toolbox.call("edit_file", {
          path: "login.html", old_text: "2    <button disabled>Login</button>", new_text: "  <button>Login</button>",
        });
        assert.equal(failed.is_error, true);
        assert.match(failed.text, /replace_lines/);
        assert.equal(await readFile(path.join(root, "login.html"), "utf8"), original);

        const read = await toolbox.call("read_file", { path: "login.html", start_line: 2, end_line: 2 });
        assert.equal(read.is_error, false, read.text);
        const revision = read.text.match(/revision: ([a-f0-9]{64})/)?.[1];
        assert.ok(revision);
        const edited = await toolbox.call("replace_lines", {
          path: "login.html", start_line: 2, end_line: 2, revision, new_text: "  <button>Login</button>\n  <p>Welcome</p>",
        });
        assert.equal(edited.is_error, false, edited.text);
        const expected = ["<form>", "  <button>Login</button>", "  <p>Welcome</p>", "</form>"].join(newline) + trailing;
        assert.equal(await readFile(path.join(root, "login.html"), "utf8"), expected);

        const stale = await toolbox.call("replace_lines", { path: "login.html", start_line: 2, end_line: 2, revision, new_text: "stale edit" });
        assert.equal(stale.is_error, true);
        assert.match(stale.text, /changed since read_file/);
        assert.equal(await readFile(path.join(root, "login.html"), "utf8"), expected);

        const fresh = await toolbox.call("read_file", { path: "login.html", start_line: 2, end_line: 3 });
        const deleted = await toolbox.call("replace_lines", {
          path: "login.html", start_line: 2, end_line: 3,
          revision: fresh.text.match(/revision: ([a-f0-9]{64})/)?.[1], new_text: "",
        });
        assert.equal(deleted.is_error, false, deleted.text);
        assert.equal(await readFile(path.join(root, "login.html"), "utf8"), ["<form>", "</form>"].join(newline) + trailing);
      }
    }
  } finally {
    await toolbox.close();
    await workspace.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("line replacements refuse invalid ranges and protected or escaping paths without changing files", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-line-edit-guard-test-"));
  const workspace = new RunWorkspace(root, detectToolchain(["login.html"]), [".env"], "line-edit-guard", {} as SandboxDriver);
  const toolbox = await McpToolbox.connect([workspaceServer(workspace)]);
  try {
    for (const file of ["login.html", ".env"]) await writeFile(path.join(root, file), "first\nsecond\n");
    const read = await toolbox.call("read_file", { path: "login.html" });
    const revision = read.text.match(/revision: ([a-f0-9]{64})/)?.[1];
    for (const range of [
      { path: "login.html", start_line: 2, end_line: 1 },
      { path: "login.html", start_line: 1, end_line: 3 },
      { path: "login.html", start_line: 1, end_line: 801 },
      { path: ".env", start_line: 1, end_line: 1 },
      { path: "../outside.html", start_line: 1, end_line: 1 },
    ]) {
      const result = await toolbox.call("replace_lines", { ...range, revision, new_text: "replacement" });
      assert.equal(result.is_error, true, JSON.stringify(range));
      for (const file of ["login.html", ".env"]) assert.equal(await readFile(path.join(root, file), "utf8"), "first\nsecond\n");
    }
  } finally {
    await toolbox.close();
    await workspace.close();
    await rm(root, { recursive: true, force: true });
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
      assert.match(diff.text, /\+ {4}return a \+ b/);
      const submitted = await toolbox.call("submit_fix", { root_cause: "sign", summary: "fix", acceptance_criteria: [], regression_tests: [], test_instructions: "run" });
      assert.ok(!submitted.is_error, submitted.text);
    } finally {
      await toolbox.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("read_file can read bounded ranges of files larger than the full-read limit", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-large-file-test-"));
  const workspace = new RunWorkspace(root, detectToolchain(["large.ts"]), [], "large-file", {} as SandboxDriver);
  const toolbox = await McpToolbox.connect([workspaceServer(workspace)]);
  try {
    await writeFile(path.join(root, "large.ts"), Array.from({ length: 10_000 }, (_, i) => `line ${i + 1} ${"x".repeat(80)}`).join("\n"));
    const initial = await toolbox.call("read_file", { path: "large.ts" });
    assert.equal(initial.is_error, false, initial.text);
    assert.match(initial.text, /lines 1-200 of 10000/);
    assert.doesNotMatch(initial.text, /line 201 /);
    const result = await toolbox.call("read_file", { path: "large.ts", start_line: 9000, end_line: 9002 });
    assert.equal(result.is_error, false, result.text);
    assert.match(result.text, /lines 9000-9002 of 10000/);
    assert.match(result.text, /9001 {2}line 9001/);
    assert.doesNotMatch(result.text, /line 8999|line 9003/);
    assert.equal(result.text.match(/revision: ([a-f0-9]{64})/)?.[1], initial.text.match(/revision: ([a-f0-9]{64})/)?.[1]);
    assert.equal((await toolbox.call("read_file", { path: "large.ts", start_line: 3, end_line: 2 })).is_error, true);
  } finally {
    await toolbox.close();
    await workspace.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("failed sandbox commands and checks are tool errors, not successful tool results", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-failed-check-test-"));
  const driver: SandboxDriver = {
    name: "test",
    create: async () => ({ id: "test", driver: "test", workdir: "/workspace" }),
    exec: async () => ({ exit_code: 1, stdout: "", stderr: "Assertion failed", duration_seconds: 0, ok: false }),
    putDirectory: async () => {},
    getDirectory: async () => {},
    destroy: async () => {},
  };
  const workspace = new RunWorkspace(root, detectToolchain(["package.json"]), [], "failed-check", driver);
  const toolbox = await McpToolbox.connect([sandboxServer(workspace)]);
  try {
    for (const [name, input] of [["run_checks", { steps: ["test"] }], ["run_command", { command: "npm test" }]] as const) {
      const result = await toolbox.call(name, input);
      assert.equal(result.is_error, true, result.text);
      assert.match(result.text, /Assertion failed/);
    }
  } finally {
    await toolbox.close();
    await workspace.close();
  }
});

test("sandbox commands cannot outlive the remaining run budget", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sdlc-command-deadline-test-"));
  const timeouts: string[] = [];
  const driver: SandboxDriver = {
    name: "test",
    create: async () => ({ id: "test", driver: "test", workdir: "/workspace" }),
    exec: async (_handle, command) => {
      timeouts.push(command[3]);
      return { exit_code: 0, stdout: "", stderr: "", duration_seconds: 0, ok: true };
    },
    putDirectory: async () => {},
    getDirectory: async () => {},
    destroy: async () => {},
  };
  const workspace = new RunWorkspace(root, detectToolchain(["package.json"]), [], "deadline", driver);
  try {
    workspace.deadline = Date.now() + 2000;
    await workspace.run("test", "npm test", 900);
    assert.ok(Number(timeouts[0]) <= 2 && Number(timeouts[0]) >= 1);
    workspace.deadline = Date.now() - 1;
    await assert.rejects(workspace.run("test", "npm test"), /deadline has been reached/);
    assert.equal(timeouts.length, 1);
  } finally {
    await workspace.close();
  }
});
