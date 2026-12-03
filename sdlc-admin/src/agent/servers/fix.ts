import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { diffText } from "../../repo.js";
import type { RunWorkspace } from "../../runs/workspace.js";
import { imageMimeType, type TicketClient, type WorkItemDetails } from "../../tickets/common.js";
import { ticketBrief } from "../../tickets/service.js";
import { fail, guarded, ok, okJson } from "../toolbox.js";

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const checkSteps = ["install", "build", "lint", "test"] as const;

/** Work-item MCP server: the request or ticket snapshot for this run and its attachments (screenshots, logs). */
export function ticketServer(ticket: WorkItemDetails, client: TicketClient | null): McpServer {
  const server = new McpServer({ name: "ticket", version: "1.0.0" });
  server.registerTool("get_ticket", {
    description: "Returns the work item being handled: title, description, acceptance criteria, repro steps, comments and attachment names. It may be a direct user request or an imported ticket.",
    inputSchema: {},
  }, guarded(async () => okJson({ summary: ticketBrief(ticket), related: ticket.related, labels: ticket.labels })));

  server.registerTool("view_ticket_attachment", {
    description: "Opens a ticket attachment by file name. Images (screenshots) are returned as images; text files (logs, stack traces) as text.",
    inputSchema: { name: z.string().describe("Attachment file name exactly as listed by get_ticket") },
  }, guarded(async ({ name }: { name: string }) => {
    const attachment = ticket.attachments.find((item) => item.name === name);
    if (!attachment) return fail(`No attachment named ${name}. Available: ${ticket.attachments.map((item) => item.name).join(", ") || "none"}`);
    if (!client) return fail("The ticket system is not connected, so attachments cannot be downloaded");
    const file = await client.downloadAttachment(attachment, MAX_ATTACHMENT_BYTES);
    const image = imageMimeType({ mime_type: file.mime_type, name: attachment.name });
    if (image) return { content: [{ type: "image" as const, data: file.data.toString("base64"), mimeType: image }] };
    if (file.data.subarray(0, 8000).includes(0)) return fail(`${name} is a binary ${file.mime_type} file and cannot be shown`);
    return ok(file.data.toString("utf8").slice(0, 100_000));
  }));
  return server;
}

/** Workspace MCP server: read, search and edit the cloned repository (protected paths are refused). */
export function workspaceServer(workspace: RunWorkspace): McpServer {
  const server = new McpServer({ name: "workspace", version: "1.0.0" });

  server.registerTool("list_files", {
    description: "Lists repository files (tracked and new), optionally under a directory.",
    inputSchema: {
      directory: z.string().optional().describe("Repository-relative directory, e.g. src/auth"),
      limit: z.number().int().min(1).max(2000).optional(),
    },
  }, guarded(async ({ directory, limit }: { directory?: string; limit?: number }) => {
    const { files, total } = await workspace.listFiles(directory ?? "", limit ?? 500);
    return ok(`${total} files${total > files.length ? ` (showing ${files.length})` : ""}\n${files.join("\n")}`);
  }));

  server.registerTool("read_file", {
    description: "Reads a text file with display-only line numbers and a file revision for replace_lines. Defaults to 200 lines; use targeted start_line/end_line ranges (at most 800 lines) instead of repeatedly reading whole files.",
    inputSchema: {
      path: z.string(),
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    },
  }, guarded(async ({ path, start_line, end_line }: { path: string; start_line?: number; end_line?: number }) => {
    const start = start_line ?? 1;
    const requestedEnd = end_line ?? start + 199;
    const { lines, total, revision } = await workspace.readLines(path, start, requestedEnd);
    const end = Math.min(requestedEnd, total);
    const width = String(end).length;
    const body = lines.map((line, index) => `${String(start + index).padStart(width)}  ${line}`).join("\n");
    return ok(`${path} (lines ${start}-${end} of ${total})\nrevision: ${revision}\nLine numbers are display-only: exclude them from edits. For replace_lines, use this revision and the displayed line range.\n${body}`);
  }));

  server.registerTool("search_code", {
    description: "Searches file contents with an extended regular expression (git grep). Returns path:line:text matches.",
    inputSchema: {
      pattern: z.string().min(1),
      glob: z.string().optional().describe("Limit to files matching a glob, e.g. **/*.java"),
    },
  }, guarded(async ({ pattern, glob }: { pattern: string; glob?: string }) => {
    const matches = await workspace.search(pattern, glob);
    return ok(matches.length ? matches.join("\n") : "No matches.");
  }));

  server.registerTool("write_file", {
    description: "Creates or overwrites a file with the full new content. Prefer edit_file for small changes to existing files.",
    inputSchema: { path: z.string(), content: z.string() },
  }, guarded(async ({ path, content }: { path: string; content: string }) => {
    await workspace.writeText(path, content);
    return ok(`Wrote ${path} (${content.split("\n").length} lines).`);
  }));

  server.registerTool("edit_file", {
    description: "Replaces an exact snippet in a file. old_text must match exactly (including indentation, without read_file's display line numbers) and be unique unless replace_all is true. On a mismatch, read the affected range and use replace_lines with its revision instead of repeating the failed snippet.",
    inputSchema: {
      path: z.string(),
      old_text: z.string().min(1),
      new_text: z.string(),
      replace_all: z.boolean().optional(),
    },
  }, guarded(async ({ path, old_text, new_text, replace_all }: { path: string; old_text: string; new_text: string; replace_all?: boolean }) => {
    const current = await workspace.readText(path);
    // Windows checkouts (core.autocrlf) use CRLF while models write LF: match and write in the file's own line ending.
    if (current.includes("\r\n") && !old_text.includes("\r\n")) {
      old_text = old_text.replace(/\n/g, "\r\n");
      new_text = new_text.replace(/\r?\n/g, "\r\n");
    }
    const count = current.split(old_text).length - 1;
    if (!count) return fail(`old_text was not found in ${path}. Do not repeat this snippet. Read the affected range with read_file, then use replace_lines with its revision and line numbers, or copy exact text without display line numbers.`);
    if (count > 1 && !replace_all) return fail(`old_text appears ${count} times in ${path}; include more context or set replace_all`);
    await workspace.writeText(path, replace_all ? current.split(old_text).join(new_text) : current.replace(old_text, () => new_text));
    return ok(`Edited ${path} (${replace_all ? count : 1} replacement${count > 1 && replace_all ? "s" : ""}).`);
  }));

  server.registerTool("replace_lines", {
    description: "Safely replaces an inclusive range of complete lines using the exact file revision returned by read_file. Use this after an edit_file mismatch; no old_text copy is needed. Refuses stale revisions, invalid ranges and protected paths. new_text must not include display line numbers; an empty string deletes the range. Read again before another replacement.",
    inputSchema: {
      path: z.string(),
      start_line: z.number().int().min(1),
      end_line: z.number().int().min(1),
      revision: z.string().regex(/^[a-f0-9]{64}$/),
      new_text: z.string(),
    },
  }, guarded(async ({ path, start_line, end_line, revision, new_text }: { path: string; start_line: number; end_line: number; revision: string; new_text: string }) => {
    await workspace.replaceLines(path, start_line, end_line, revision, new_text);
    return ok(`Replaced lines ${start_line}-${end_line} in ${path}. Read the file again before another line-range edit.`);
  }));

  server.registerTool("delete_file", {
    description: "Deletes a file.",
    inputSchema: { path: z.string() },
  }, guarded(async ({ path }: { path: string }) => {
    await workspace.deleteFile(path);
    return ok(`Deleted ${path}.`);
  }));

  server.registerTool("show_diff", {
    description: "Shows the unified diff of all changes made so far against the base branch.",
    inputSchema: {},
  }, guarded(async () => {
    const diff = await diffText(workspace.root, 60_000);
    return ok(diff.trim() ? diff : "No changes yet.");
  }));
  return server;
}

/** Sandbox MCP server: runs the project's own toolchain and arbitrary commands in the isolated container. */
export function sandboxServer(workspace: RunWorkspace): McpServer {
  const server = new McpServer({ name: "sandbox", version: "1.0.0" });

  server.registerTool("get_toolchain", {
    description: "Shows the detected stack, container image and the install/build/lint/test commands for this project.",
    inputSchema: {},
  }, guarded(async () => okJson(workspace.runConfig)));

  server.registerTool("run_checks", {
    description: "Runs the project's install/build/lint/test commands in the sandbox (default: build, lint, test). Install is needed once before the others.",
    inputSchema: { steps: z.array(z.enum(checkSteps)).optional() },
  }, guarded(async ({ steps }: { steps?: Array<(typeof checkSteps)[number]> }) => {
    const results = [];
    let failed = false;
    for (const step of steps ?? ["build", "lint", "test"]) {
      const result = await workspace.run(step, workspace.runConfig[step]);
      failed ||= result.status === "failed";
      results.push(`## ${step}: ${result.status}${result.exit_code !== null ? ` (exit ${result.exit_code}, ${result.duration_seconds}s)` : ""}\n$ ${result.command ?? "(none)"}\n${result.output}`);
    }
    return failed ? fail(results.join("\n\n")) : ok(results.join("\n\n"));
  }));

  server.registerTool("run_command", {
    description: "Runs a shell command in the sandbox from the project working directory, e.g. a single test file or a reproduction script. The sandbox has no access to credentials.",
    inputSchema: {
      command: z.string().min(1),
      timeout_seconds: z.number().int().min(5).max(1800).optional(),
    },
  }, guarded(async ({ command, timeout_seconds }: { command: string; timeout_seconds?: number }) => {
    const result = await workspace.run("command", command, timeout_seconds ?? 600);
    const output = `exit ${result.exit_code} (${result.duration_seconds}s)\n${result.output}`;
    return result.status === "failed" ? fail(output) : ok(output);
  }));
  return server;
}

export const submitFixSchema = {
  commit_title: z.string().max(60).optional().describe("4-5 word summary of the fix for the commit message, e.g. 'Add Google SSO login button'"),
  root_cause: z.string().min(1).describe("What caused the defect, with file/function references"),
  summary: z.string().min(1).describe("What was changed and why, in a few sentences"),
  acceptance_criteria: z.array(z.object({
    criterion: z.string().max(4000),
    how_met: z.string().max(4000),
    status: z.enum(["claimed", "not_met"]).optional(),
    implementation_paths: z.array(z.string().max(500)).max(50).optional(),
    test_paths: z.array(z.string().max(500)).max(50).optional(),
  })).describe("Each acceptance criterion from the ticket and how the change satisfies it"),
  regression_tests: z.array(z.string()).describe("Paths of tests added or updated that fail before the fix and pass after"),
  test_instructions: z.string().min(1).describe("Step-by-step manual test instructions for the developer"),
};

export type SubmittedFix = {
  commit_title?: string;
  root_cause: string;
  summary: string;
  acceptance_criteria: Array<{ criterion: string; how_met: string; status?: "claimed" | "not_met"; implementation_paths?: string[]; test_paths?: string[] }>;
  regression_tests: string[];
  test_instructions: string;
};

/** Control MCP server: how the agent finishes — submit the fix, or ask the user for missing information. */
export function controlServer(workspace: RunWorkspace): McpServer {
  const server = new McpServer({ name: "fix-control", version: "1.0.0" });
  server.registerTool("submit_fix", {
    description: "Call once the fix and its regression test are complete and checks pass. The platform then re-verifies everything independently before pushing.",
    inputSchema: submitFixSchema,
  }, guarded(async () => {
    const diff = await diffText(workspace.root, 1000);
    if (!diff.trim()) return fail("There are no changes to submit; make the fix first");
    return ok("Submitted. The platform will now verify the change independently.");
  }));

  server.registerTool("request_clarification", {
    description: "Stops the run and asks the user a question when the ticket or acceptance criteria are too unclear to fix safely.",
    inputSchema: { question: z.string().min(1) },
  }, guarded(async () => ok("Question sent to the user. The run will pause.")));
  return server;
}
