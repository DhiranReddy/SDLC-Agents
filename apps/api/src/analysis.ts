import { createHash } from "node:crypto";
import { z } from "zod";
import type { ChangeType, Severity } from "./models.js";

export const ANALYSIS_HASH_VERSION = 1;
export const MAX_FINDINGS = 50;
export const MAX_TEXT = 5_000;
export const MAX_DIFF = 20_000;
export const MAX_PATH = 400;
export const MAX_REFERENCES = 50;

const severity = z.enum(["low", "medium", "high"]);
const changeType = z.enum(["add", "modify", "delete", "rename"]);
const symbol = z.object({
  kind: z.string().max(40).optional(),
  name: z.string().max(200).optional(),
  class: z.string().max(200).optional(),
}).nullable().optional().transform((value) => {
  if (!value) return null;
  const entries = Object.entries(value).filter(([, item]) => Boolean(item));
  return entries.length ? Object.fromEntries(entries) : null;
});

export class AnalysisRejected extends Error {}

export function safeRepoPath(raw: string): string {
  const path = raw.trim();
  if (!path) throw new AnalysisRejected("empty file path");
  if (path.length > MAX_PATH) throw new AnalysisRejected(`file path exceeds ${MAX_PATH} characters`);
  if (path.includes("\0")) throw new AnalysisRejected("file path contains a null byte");
  if (path.includes("\\")) throw new AnalysisRejected(`file path must use forward slashes: ${JSON.stringify(path)}`);
  if (path.startsWith("/")) throw new AnalysisRejected(`file path must be repository-relative: ${JSON.stringify(path)}`);
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) throw new AnalysisRejected(`file path escapes the repository: ${JSON.stringify(path)}`);
  const normalized = parts.join("/");
  if (!normalized) throw new AnalysisRejected(`file path does not name a file: ${JSON.stringify(path)}`);
  return normalized;
}

const findingSchema = z.object({
  file_path: z.string().transform((value, ctx) => {
    try {
      return safeRepoPath(value);
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: error instanceof Error ? error.message : "invalid repository path",
      });
      return z.NEVER;
    }
  }),
  symbol,
  line_start: z.number().int().min(1).nullable().optional().default(null),
  line_end: z.number().int().min(1).nullable().optional().default(null),
  change_type: changeType,
  rationale: z.string().min(1).max(MAX_TEXT),
  proposed_change: z.string().min(1).max(MAX_TEXT),
  diff_sketch: z.string().max(MAX_DIFF).nullable().optional().default(null),
  blast_radius: z.array(z.string()).max(MAX_REFERENCES).default([]),
  tests_affected: z.array(z.string()).max(MAX_REFERENCES).default([]),
  risk: severity.default("medium"),
  confidence: severity.default("medium"),
}).superRefine((item, ctx) => {
  if (item.line_start !== null && item.line_end !== null && item.line_end < item.line_start) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "line_end precedes line_start", path: ["line_end"] });
  }
  if (item.change_type === "add" && item.line_start !== null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a new file cannot have a line range", path: ["line_start"] });
  }
});

export const analysisSchema = z.object({
  summary: z.string().min(1).max(MAX_TEXT),
  confidence: severity.default("medium"),
  risk: severity.default("medium"),
  findings: z.array(findingSchema).min(1).max(MAX_FINDINGS),
  open_questions: z.array(z.string()).max(MAX_REFERENCES).default([]),
  out_of_scope: z.array(z.string()).max(MAX_REFERENCES).default([]),
});

export type AnalysisInput = z.infer<typeof analysisSchema>;
export type FindingInput = AnalysisInput["findings"][number];

export function parseAnalysis(payload: unknown, knownFiles?: Set<string>): AnalysisInput {
  const result = analysisSchema.safeParse(payload);
  if (!result.success) {
    throw new AnalysisRejected(`analysis failed validation: ${result.error.issues.length} problem(s)`);
  }
  if (knownFiles) {
    const missing = [...new Set(result.data.findings
      .filter((finding) => finding.change_type !== "add" && !knownFiles.has(finding.file_path))
      .map((finding) => finding.file_path))].sort();
    if (missing.length) {
      throw new AnalysisRejected(`analysis references files not in the repository: ${JSON.stringify(missing)}`);
    }
  }
  return result.data;
}

export interface AnalysisRun {
  analysis_summary: string | null;
  analysis_confidence: Severity | null;
  analysis_risk: Severity | null;
}

export interface AnalysisFinding {
  ordinal: number;
  file_path: string;
  symbol: Record<string, unknown> | null;
  line_start: number | null;
  line_end: number | null;
  change_type: ChangeType;
  rationale: string;
  proposed_change: string;
  diff_sketch: string | null;
  blast_radius: string[] | null;
  tests_affected: string[] | null;
  risk: Severity;
  confidence: Severity;
}

export function canonicalPayload(run: AnalysisRun, findings: AnalysisFinding[]): object {
  return {
    version: ANALYSIS_HASH_VERSION,
    summary: run.analysis_summary,
    confidence: run.analysis_confidence,
    risk: run.analysis_risk,
    findings: [...findings].sort((a, b) => a.ordinal - b.ordinal).map((finding) => ({
      ordinal: finding.ordinal,
      file_path: finding.file_path,
      symbol: finding.symbol,
      line_start: finding.line_start,
      line_end: finding.line_end,
      change_type: finding.change_type,
      rationale: finding.rationale,
      proposed_change: finding.proposed_change,
      diff_sketch: finding.diff_sketch,
      blast_radius: [...(finding.blast_radius ?? [])].sort(),
      tests_affected: [...(finding.tests_affected ?? [])].sort(),
      risk: finding.risk,
      confidence: finding.confidence,
    })),
  };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computeAnalysisHash(run: AnalysisRun, findings: AnalysisFinding[]): string {
  return createHash("sha256").update(stableStringify(canonicalPayload(run, findings)), "utf8").digest("hex");
}
