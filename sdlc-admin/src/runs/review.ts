import type { SubmittedFix } from "../agent/servers/fix.js";
import { scanText } from "../secretscan.js";
import { sanitizeSandboxText } from "./workspace.js";

const MAX_BYTES = 512 * 1024;
const MAX_LINES = 5000;
const MAX_FILES = 100;
export const testFilePattern = /(^|\/)(tests?|spec|specs|__tests__|testing)\/|[._-](test|spec)s?\.[^/]+$|Tests?\.(cs|java|kt|php|scala|vb|fs)$|_test\.(go|py|c|cc|cpp|rb)$|(^|\/)test_[^/]+\.py$|\.spec\.ts$/i;

const displayText = (text: string) => scanText(text).length ? "[REDACTED: possible credential]" : sanitizeSandboxText(text);

export interface ReviewLine {
  kind: "context" | "added" | "removed" | "hunk";
  old_line: number | null;
  new_line: number | null;
  text: string;
}

export interface ReviewDiff {
  files: Array<{ path: string; previous_path: string | null; binary: boolean; lines: ReviewLine[] }>;
  truncated: boolean;
}

/** Redact before applying the smaller per-edit streaming budget. */
export function captureLiveDiff(patch: string, maxBytes = 16_000): ReviewDiff {
  const diff = captureReviewDiff(patch);
  let bytes = 0;
  let count = 0;
  for (const file of diff.files) {
    const lines: ReviewLine[] = [];
    for (const line of file.lines) {
      const size = Buffer.byteLength(JSON.stringify(line), "utf8");
      if (count >= 160 || bytes + size > maxBytes) { diff.truncated = true; break; }
      lines.push(line);
      bytes += size;
      count++;
    }
    file.lines = lines;
  }
  return diff;
}

function gitPath(value: string, stripPrefix = true): string {
  let decoded = value;
  if (value.startsWith('"') && value.endsWith('"')) {
    const bytes: number[] = [];
    for (let index = 1; index < value.length - 1; index++) {
      if (value[index] === "\\") {
        const octal = /^[0-7]{3}/.exec(value.slice(index + 1));
        if (octal) { bytes.push(parseInt(octal[0], 8)); index += 3; continue; }
        const escaped = value[++index];
        bytes.push(...Buffer.from(({ t: "\t", n: "\n", r: "\r" }[escaped] ?? escaped)));
      } else {
        const point = value.codePointAt(index)!;
        bytes.push(...Buffer.from(String.fromCodePoint(point)));
        if (point > 0xffff) index++;
      }
    }
    decoded = Buffer.from(bytes).toString("utf8");
  }
  return displayText(stripPrefix ? decoded.replace(/^[ab]\//, "") : decoded);
}

/** A bounded display snapshot, never a patch that can be applied or trusted as executable content. */
export function captureReviewDiff(patch: string): ReviewDiff {
  const bytes = Buffer.from(patch);
  const result: ReviewDiff = { files: [], truncated: bytes.length > MAX_BYTES };
  let current: ReviewDiff["files"][number] | undefined;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  let lineCount = 0;
  let privateKey = false;
  const input = bytes.subarray(0, MAX_BYTES).toString("utf8");
  const lines = input.split("\n");
  if (result.truncated) lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (result.files.length === MAX_FILES) { result.truncated = true; break; }
      const paths = /^diff --git ("(?:\\.|[^"\\])*"|a\/.*?) ("(?:\\.|[^"\\])*"|b\/.*)$/.exec(line);
      current = { path: paths ? gitPath(paths[2]) : "Unknown path", previous_path: null, binary: false, lines: [] };
      result.files.push(current);
      inHunk = false;
      privateKey = false;
      continue;
    }
    if (!current) continue;
    if (line.startsWith("@@ ")) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (!hunk) { result.truncated = true; continue; }
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      current.lines.push({ kind: "hunk", old_line: null, new_line: null, text: displayText(line) });
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("--- ") && line.slice(4) !== "/dev/null") current.previous_path = gitPath(line.slice(4));
      if (line.startsWith("+++ ") && line.slice(4) !== "/dev/null") current.path = gitPath(line.slice(4));
      const move = /^(?:rename|copy) (from|to) (.*)$/.exec(line);
      if (move?.[1] === "from") current.previous_path = gitPath(move[2], false);
      if (move?.[1] === "to") current.path = gitPath(move[2], false);
      if (line === "GIT binary patch" || line.startsWith("Binary files ")) current.binary = true;
      continue;
    }
    const kind = line[0] === "+" ? "added" : line[0] === "-" ? "removed" : line[0] === " " ? "context" : null;
    if (!kind) continue;
    if (++lineCount > MAX_LINES) { result.truncated = true; break; }
    const content = line.slice(1);
    if (/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(content)) privateKey = true;
    current.lines.push({
      kind,
      old_line: kind === "added" ? null : oldLine++,
      new_line: kind === "removed" ? null : newLine++,
      text: privateKey ? "[REDACTED: possible credential]" : displayText(content),
    });
    if (/-----END (?:[A-Z ]+ )?PRIVATE KEY-----/.test(content)) privateKey = false;
  }
  for (const file of result.files) if (file.previous_path === file.path) file.previous_path = null;
  return result;
}

export interface CriterionEvidence {
  criterion: string;
  status: "unaddressed" | "claimed" | "evidence_recorded" | "not_met";
  explanation: string | null;
  implementation_paths: string[];
  test_paths: string[];
  test_check: "passed" | "failed" | "not_run";
}

const criterionKey = (text: string) => text.replace(/^\s*(?:[-*]\s+|\d+[.)]\s+)/, "").trim().replace(/\s+/g, " ").toLowerCase();

export function requirementsEvidence(
  criteria: string | null,
  submitted: SubmittedFix | null,
  files: Array<{ path: string }>,
  checks: Array<{ name: string; status: string }>,
): { items: CriterionEvidence[]; truncated: boolean } {
  const original = (criteria ?? "").split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
  const changed = new Set(files.map((file) => file.path));
  const test = checks.find((check) => check.name === "test");
  const testCheck = test?.status === "passed" ? "passed" : test?.status === "failed" ? "failed" : "not_run";
  return {
    truncated: original.length > 100,
    items: original.slice(0, 100).map((criterion) => {
      const claim = submitted?.acceptance_criteria.find((item) => criterionKey(item.criterion) === criterionKey(criterion));
      const implementation = [...new Set(claim?.implementation_paths ?? [])].filter((file) => changed.has(file)).slice(0, 50);
      const tests = [...new Set(claim?.test_paths ?? [])]
        .filter((file) => changed.has(file) && testFilePattern.test(file) && submitted?.regression_tests.includes(file)).slice(0, 50);
      return {
        criterion,
        status: claim?.status === "not_met" ? "not_met" : !claim?.how_met.trim() ? "unaddressed"
          : implementation.length && tests.length && testCheck === "passed" ? "evidence_recorded" : "claimed",
        explanation: claim?.how_met.trim().slice(0, 4000) || null,
        implementation_paths: implementation,
        test_paths: tests,
        test_check: testCheck,
      };
    }),
  };
}
