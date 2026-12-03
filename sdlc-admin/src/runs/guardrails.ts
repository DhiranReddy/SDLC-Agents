import type { AgentResult } from "../agent/loop.js";
import path from "node:path";
import { settings } from "../config.js";

export interface RunLimits {
  maxTokens: number;
  maxWallSeconds: number;
  maxToolCalls: number;
}

export function runLimits(source: Pick<typeof settings, "RUN_MAX_TOKENS" | "RUN_MAX_WALL_SECONDS" | "RUN_MAX_TOOL_CALLS"> = settings): RunLimits {
  return { maxTokens: source.RUN_MAX_TOKENS, maxWallSeconds: source.RUN_MAX_WALL_SECONDS, maxToolCalls: source.RUN_MAX_TOOL_CALLS };
}

/** A per-run cap was hit; the message is shown to the user as the run's failure reason. */
export class RunLimitExceeded extends Error {
  constructor(readonly limit: "tokens" | "wall_time" | "tool_calls" | "edit_failures", message: string) {
    super(message);
  }
}

const formatNumber = (value: number) => value.toLocaleString("en-US");

function duration(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} seconds`;
}

/** Tracks one run's token use, tool calls and deadline against its caps. */
export class RunGuard {
  readonly usage = { input_tokens: 0, output_tokens: 0 };
  readonly toolCalls = { count: 0 };
  readonly deadline: number;
  private readonly failedEdits = new Map<string, number>();

  constructor(readonly limits: RunLimits = runLimits(), startedAt = Date.now()) {
    this.deadline = startedAt + limits.maxWallSeconds * 1000;
  }

  get totalTokens(): number {
    return this.usage.input_tokens + this.usage.output_tokens;
  }

  /** Throws once the wall-time cap has passed. */
  checkTime(now = Date.now()): void {
    if (now > this.deadline) {
      throw new RunLimitExceeded("wall_time", `Run stopped: it reached the time limit of ${duration(this.limits.maxWallSeconds)} per run (run.max_wall_seconds).`);
    }
  }

  /** Reads do not reset failures; only a successful mutation of the same file shows progress. */
  recordToolResult(name: string, input: unknown, isError: boolean): void {
    if (!["edit_file", "replace_lines", "write_file", "delete_file"].includes(name)) return;
    if (typeof input !== "object" || input === null || !("path" in input) || typeof input.path !== "string") return;
    const file = path.posix.normalize(input.path.trim().replaceAll("\\", "/"));
    if (!isError) {
      this.failedEdits.delete(file);
      return;
    }
    if (name !== "edit_file" && name !== "replace_lines") return;
    const failures = (this.failedEdits.get(file) ?? 0) + 1;
    this.failedEdits.set(file, failures);
    if (failures >= 3) {
      throw new RunLimitExceeded("edit_failures", `Run stopped: ${file} had 3 failed edits without a successful write. The model could not apply the change safely. Use a fresh read_file revision with replace_lines rather than repeating failed snippets.`);
    }
  }

  /** The cap behind an agent loop's stop reason, if any. */
  limitFor(stop: AgentResult["stop"]): RunLimitExceeded | null {
    if (stop === "max_tokens") {
      return new RunLimitExceeded("tokens", `Run stopped: it used ${formatNumber(this.totalTokens)} tokens, over the limit of ${formatNumber(this.limits.maxTokens)} tokens per run (run.max_tokens).`);
    }
    if (stop === "max_tool_calls") {
      return new RunLimitExceeded("tool_calls", `Run stopped: it reached the limit of ${formatNumber(this.limits.maxToolCalls)} tool calls per run (run.max_tool_calls).`);
    }
    return null;
  }
}
