import { mkdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import path from "node:path";
import { settings } from "../config.js";
import { git, trackedFiles } from "../repo.js";
import { getDriver, type ExecResult, type SandboxDriver, type SandboxHandle, type SandboxOutputStream } from "../sandbox/index.js";
import { sandboxScript, shellQuote, type RunConfig } from "../toolchain.js";
import { matchesAny, tail } from "../utils.js";

export const REMOTE_ROOT = "/workspace";
const MAX_READ_BYTES = 400_000;
const MAX_STREAMED_OUTPUT_CHARS = 80_000;
const MAX_PENDING_OUTPUT_CHARS = 4_000;
const OUTPUT_CHUNK_CHARS = 1_600;
const OUTPUT_FLUSH_MS = 300;
const REDACTION_OVERLAP_CHARS = 256;

export type CheckStatus = "passed" | "failed" | "skipped";

export type RunWorkspaceActivity =
  | { type: "file_changed"; operation: "created" | "updated" | "deleted"; path: string }
  | { type: "command_started"; name: string; command: string }
  | { type: "command_output"; name: string; stream: SandboxOutputStream; output: string }
  | { type: "command_output_truncated"; name: string }
  | { type: "command_finished"; name: string; status: CheckStatus; exit_code: number | null; duration_seconds: number };

type ActivitySink = (activity: RunWorkspaceActivity) => void | Promise<void>;

export interface CheckResult {
  name: string;
  status: CheckStatus;
  command: string | null;
  exit_code: number | null;
  duration_seconds: number;
  output: string;
}

export class WorkspaceError extends Error {}

export const EDIT_ONLY_OUTPUT =
  "Not run: no sandbox is available for this run (Docker is not running), so commands cannot be executed. " +
  "Verify the change by reading the code carefully instead.";

/**
 * A run's working copy: the repository cloned on the host (where the agent reads and edits files)
 * plus one sandbox container (where untrusted build and test commands run). Edits are synced into
 * the container incrementally before each command. In edit-only mode (no sandbox available) commands
 * are never run: repository code is never executed on the host.
 */
export class RunWorkspace {
  private handle: SandboxHandle | null = null;
  private readonly dirty = new Set<string>();
  private readonly deleted = new Set<string>();
  private synced = false;
  private streamedOutputChars = 0;
  private streamedOutputTruncationNotified = false;
  editOnly = false;
  deadline?: number;

  constructor(
    readonly root: string,
    public runConfig: RunConfig,
    readonly protectedPaths: string[],
    private readonly runId: string,
    private readonly driver: SandboxDriver = getDriver(settings.SANDBOX_DRIVER, {
      flyApiToken: settings.FLY_API_TOKEN,
      flyAppName: settings.FLY_APP_NAME,
      flyRegion: settings.FLY_REGION,
    }),
    private readonly onActivity?: ActivitySink,
  ) {}

  /** Repository-relative, normalised path; refuses anything outside the checkout or inside .git. */
  relative(input: string): string {
    const cleaned = input.trim().replaceAll("\\", "/").replace(/^\.\/+/, "");
    if (!cleaned || cleaned.includes("\0")) throw new WorkspaceError("path is empty");
    const normalized = path.posix.normalize(cleaned).replace(/^\/+/, "");
    if (normalized === "." || normalized.startsWith("..") || normalized.split("/").includes("..")) {
      throw new WorkspaceError(`path escapes the repository: ${input}`);
    }
    if (normalized === ".git" || normalized.startsWith(".git/")) throw new WorkspaceError("the .git directory is off limits");
    return normalized;
  }

  absolute(relative: string): string {
    return path.join(this.root, ...relative.split("/"));
  }

  async listFiles(directory = "", limit = 500): Promise<{ files: string[]; total: number }> {
    const prefix = directory && directory !== "." && directory !== "./" ? `${this.relative(directory)}/` : "";
    const output = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], this.root);
    const files = output.split("\0").filter((file) => file && file.startsWith(prefix) && !this.deleted.has(file));
    return { files: files.slice(0, limit), total: files.length };
  }

  async readText(input: string): Promise<string> {
    const relative = this.relative(input);
    const info = await stat(this.absolute(relative)).catch(() => null);
    if (!info?.isFile()) throw new WorkspaceError(`file not found: ${relative}`);
    if (info.size > MAX_READ_BYTES) throw new WorkspaceError(`${relative} is ${info.size} bytes; read it in line ranges`);
    const data = await readFile(this.absolute(relative));
    if (data.subarray(0, 8000).includes(0)) throw new WorkspaceError(`${relative} is a binary file`);
    return data.toString("utf8");
  }

  async readLines(input: string, start: number, end: number): Promise<{ lines: string[]; total: number; revision: string }> {
    const relative = this.relative(input);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end - start >= 800) {
      throw new WorkspaceError("Read between 1 and 800 lines, with end_line at or after start_line");
    }
    const info = await stat(this.absolute(relative));
    if (!info.isFile()) throw new WorkspaceError(`file not found: ${relative}`);
    const stream = createReadStream(this.absolute(relative), { encoding: "utf8" });
    const revision = createHash("sha256");
    stream.on("data", (chunk: string | Buffer) => {
      revision.update(chunk);
    });
    const reader = createInterface({ input: stream, crlfDelay: Infinity });
    const lines: string[] = [];
    let total = 0;
    let bytes = 0;
    try {
      for await (const line of reader) {
        total++;
        if (line.includes("\0")) throw new WorkspaceError(`${relative} is a binary file`);
        if (total >= start && total <= end) {
          bytes += Buffer.byteLength(line, "utf8");
          if (bytes > MAX_READ_BYTES) throw new WorkspaceError(`${relative}: selected lines exceed ${MAX_READ_BYTES} bytes; select fewer lines`);
          lines.push(line);
        }
      }
    } finally {
      reader.close();
      stream.destroy();
    }
    return { lines, total, revision: revision.digest("hex") };
  }

  async replaceLines(input: string, start: number, end: number, revision: string, replacement: string): Promise<void> {
    const relative = this.relative(input);
    this.assertWritable(relative);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end - start >= 800) {
      throw new WorkspaceError("Replace between 1 and 800 lines, with end_line at or after start_line");
    }
    const current = await this.readText(relative);
    if (createHash("sha256").update(current).digest("hex") !== revision) {
      throw new WorkspaceError(`${relative} changed since read_file; read the affected range again and use its new revision`);
    }
    const lines = current.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(Boolean) ?? [];
    if (end > lines.length) throw new WorkspaceError(`${relative} has ${lines.length} lines; read the file again and use an existing line range`);
    const newline = current.match(/\r\n|\r|\n/)?.[0] ?? "\n";
    let text = replacement.replace(/\r\n|\r|\n/g, newline);
    if (text && /[\r\n]$/.test(lines[end - 1]) && !/[\r\n]$/.test(text)) text += newline;
    await this.writeText(relative, lines.slice(0, start - 1).join("") + text + lines.slice(end).join(""));
  }

  /** Reads a file for detection logic; null when missing or unreadable. */
  readOptional = async (relative: string): Promise<string | null> => {
    try {
      return await this.readText(relative);
    } catch {
      return null;
    }
  };

  assertWritable(relative: string): void {
    const rule = matchesAny(relative, this.protectedPaths);
    if (rule) throw new WorkspaceError(`${relative} is protected by the project policy (${rule}) and must not be modified`);
  }

  async writeText(input: string, content: string): Promise<void> {
    const relative = this.relative(input);
    this.assertWritable(relative);
    const existed = Boolean(await stat(this.absolute(relative)).catch(() => null));
    await mkdir(path.dirname(this.absolute(relative)), { recursive: true });
    await writeFile(this.absolute(relative), content, "utf8");
    this.dirty.add(relative);
    this.deleted.delete(relative);
    await this.onActivity?.({ type: "file_changed", operation: existed ? "updated" : "created", path: relative });
  }

  async deleteFile(input: string): Promise<void> {
    const relative = this.relative(input);
    this.assertWritable(relative);
    await unlink(this.absolute(relative)).catch(() => {
      throw new WorkspaceError(`file not found: ${relative}`);
    });
    this.dirty.delete(relative);
    this.deleted.add(relative);
    await this.onActivity?.({ type: "file_changed", operation: "deleted", path: relative });
  }

  /** git grep over tracked and new files; `pattern` is an extended regular expression. */
  async search(pattern: string, glob?: string, limit = 200): Promise<string[]> {
    const args = ["grep", "-n", "-I", "--untracked", "-E", "--max-count", "50", "-e", pattern];
    if (glob) args.push("--", `:(glob)${glob}`);
    let output: string;
    try {
      output = await git(args, this.root, { timeoutMs: 60_000 });
    } catch (error) {
      // git grep exits with status 1 (and no output) when nothing matches.
      if (/failed: \s*$/.test(error instanceof Error ? error.message : "")) return [];
      throw new WorkspaceError(error instanceof Error ? error.message : String(error));
    }
    return output.split("\n").filter(Boolean).slice(0, limit).map((line) => (line.length > 400 ? `${line.slice(0, 400)}…` : line));
  }

  private async ensureSandbox(): Promise<SandboxHandle> {
    if (this.handle) return this.handle;
    this.handle = await this.driver.create({
      image: this.runConfig.image,
      workdir: REMOTE_ROOT,
      cpu_limit: settings.SANDBOX_CPU_LIMIT,
      memory_mb: settings.SANDBOX_MEMORY_MB,
      disk_mb: settings.SANDBOX_DISK_MB,
      timeout_seconds: settings.RUN_MAX_WALL_SECONDS,
      network: settings.SANDBOX_NETWORK,
      labels: { run_id: this.runId },
    });
    this.synced = false;
    return this.handle;
  }

  /** Copies the checkout (first time) or only the files changed since the last command into the sandbox. */
  private async sync(handle: SandboxHandle): Promise<void> {
    if (!this.synced) {
      await this.driver.putDirectory(handle, this.root, REMOTE_ROOT, { exclude: [".git"] });
      this.synced = true;
    } else if (this.dirty.size) {
      await this.driver.putDirectory(handle, this.root, REMOTE_ROOT, { only: [...this.dirty] });
    }
    if (this.deleted.size) {
      const targets = [...this.deleted].map((file) => shellQuote(path.posix.join(REMOTE_ROOT, file))).join(" ");
      await this.driver.exec(handle, ["sh", "-c", `rm -f ${targets}`], { timeout_seconds: 60 });
    }
    this.dirty.clear();
    this.deleted.clear();
  }

  /** Null when the sandbox driver can run commands, otherwise why it cannot. */
  async sandboxUnavailableReason(): Promise<string | null> {
    return (await this.driver.unavailableReason?.()) ?? null;
  }

  /** Runs a shell command in the sandbox with the project's toolchain environment. */
  async run(name: string, command: string | null, timeoutSeconds = settings.SANDBOX_COMMAND_TIMEOUT_SECONDS): Promise<CheckResult> {
    if (!command) return { name, status: "skipped", command: null, exit_code: null, duration_seconds: 0, output: "No command configured." };
    if (this.editOnly) return { name, status: "skipped", command, exit_code: null, duration_seconds: 0, output: EDIT_ONLY_OUTPUT };
    if (this.deadline !== undefined) {
      const remaining = this.deadline - Date.now();
      if (remaining <= 0) throw new WorkspaceError("The run's wall-clock deadline has been reached; command was not started.");
      timeoutSeconds = Math.min(timeoutSeconds, Math.max(1, Math.ceil(remaining / 1000)));
    }
    const started = Date.now();
    await this.onActivity?.({ type: "command_started", name, command: sanitizeSandboxText(command) });
    const pending: Record<SandboxOutputStream, string> = { stdout: "", stderr: "" };
    const rawPending: Record<SandboxOutputStream, string> = { stdout: "", stderr: "" };
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let outputQueue = Promise.resolve();
    let outputError: unknown;
    let truncated = false;
    const queueOutput = (stream: SandboxOutputStream, output: string) => {
      outputQueue = outputQueue.then(async () => {
        if (!outputError) {
          try {
            await this.onActivity?.({ type: "command_output", name, stream, output });
          } catch (error) {
            outputError = error;
          }
        }
      });
    };
    const enqueueSanitizedOutput = (stream: SandboxOutputStream, output: string) => {
      if (!output) return;
      const remaining = MAX_STREAMED_OUTPUT_CHARS - this.streamedOutputChars;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      const accepted = output.slice(0, remaining);
      this.streamedOutputChars += accepted.length;
      if (accepted.length < output.length) truncated = true;
      pending[stream] += accepted;
      if (pending[stream].length > MAX_PENDING_OUTPUT_CHARS) {
        while (pending[stream].length > MAX_PENDING_OUTPUT_CHARS) {
          const chunk = pending[stream].slice(0, OUTPUT_CHUNK_CHARS);
          pending[stream] = pending[stream].slice(OUTPUT_CHUNK_CHARS);
          queueOutput(stream, chunk);
        }
      }
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = undefined;
          flushOutput();
        }, OUTPUT_FLUSH_MS);
      }
    };
    const enqueueOutput = (stream: SandboxOutputStream, text: string) => {
      rawPending[stream] += text;
      const lastLineEnd = rawPending[stream].lastIndexOf("\n") + 1;
      const safeLength = Math.max(lastLineEnd, rawPending[stream].length - REDACTION_OVERLAP_CHARS);
      if (safeLength > 0) {
        enqueueSanitizedOutput(stream, sanitizeSandboxText(rawPending[stream].slice(0, safeLength)));
        rawPending[stream] = rawPending[stream].slice(safeLength);
      }
    };
    const flushOutput = () => {
      for (const stream of ["stdout", "stderr"] as const) {
        const buffered = pending[stream];
        pending[stream] = "";
        for (let offset = 0; offset < buffered.length; offset += OUTPUT_CHUNK_CHARS) {
          queueOutput(stream, buffered.slice(offset, offset + OUTPUT_CHUNK_CHARS));
        }
      }
    };
    const finishOutput = async () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      for (const stream of ["stdout", "stderr"] as const) {
        enqueueSanitizedOutput(stream, sanitizeSandboxText(rawPending[stream]));
        rawPending[stream] = "";
      }
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      flushOutput();
      await outputQueue;
      if (outputError) throw outputError;
      if (truncated && !this.streamedOutputTruncationNotified) {
        await this.onActivity?.({ type: "command_output_truncated", name });
        this.streamedOutputTruncationNotified = true;
      }
    };
    // `timeout` ends only this command; the driver's own timeout is a backstop that kills the container.
    let result: ExecResult;
    try {
      const handle = await this.ensureSandbox();
      await this.sync(handle);
      const script = sandboxScript(this.runConfig, command, REMOTE_ROOT);
      result = await this.driver.exec(handle, ["timeout", "-s", "KILL", String(timeoutSeconds), "sh", "-c", script], {
        timeout_seconds: timeoutSeconds + 60,
        onOutput: enqueueOutput,
      });
    } catch (error) {
      await finishOutput();
      await this.onActivity?.({
        type: "command_finished",
        name,
        status: "failed",
        exit_code: null,
        duration_seconds: Math.round((Date.now() - started) / 1000),
      });
      throw error;
    }
    await finishOutput();
    const timedOut = result.exit_code === 137;
    const check: CheckResult = {
      name,
      status: result.ok ? "passed" : "failed",
      command: sanitizeSandboxText(command),
      exit_code: result.exit_code,
      duration_seconds: Math.round(result.duration_seconds),
      output: tail(sanitizeSandboxText(`${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}${timedOut ? `\n[killed after ${timeoutSeconds}s]` : ""}`), 12_000),
    };
    await this.onActivity?.({
      type: "command_finished",
      name,
      status: check.status,
      exit_code: check.exit_code,
      duration_seconds: check.duration_seconds,
    });
    return check;
  }

  /** Drops the sandbox so the next command starts from a clean container (used for independent verification). */
  async resetSandbox(): Promise<void> {
    if (this.handle) await this.driver.destroy(this.handle).catch(() => undefined);
    this.handle = null;
    this.synced = false;
    this.dirty.clear();
    this.deleted.clear();
  }

  async trackedFiles(): Promise<string[]> {
    return trackedFiles(this.root);
  }

  async close(): Promise<void> {
    await this.resetSandbox();
    await rm(this.root, { recursive: true, force: true });
  }
}

export function sanitizeSandboxText(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g, "")
    .replace(/\b(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1$2[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}
