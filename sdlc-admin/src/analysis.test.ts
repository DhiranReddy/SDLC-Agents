import assert from "node:assert/strict";
import test from "node:test";
import {
  AnalysisRejected,
  computeAnalysisHash,
  parseAnalysis,
  safeRepoPath,
  type AnalysisFinding,
} from "./analysis.js";

const payload = (finding: Record<string, unknown> = {}) => ({
  summary: "A change summary",
  findings: [{
    file_path: "src/Client.ts",
    change_type: "modify",
    rationale: "It is needed.",
    proposed_change: "Add bounded retries.",
    ...finding,
  }],
});

test("safeRepoPath normalizes equivalent relative paths", () => {
  assert.equal(safeRepoPath("./src//Client.ts"), "src/Client.ts");
});

test("analysis rejects paths that can escape the checkout", () => {
  for (const filePath of ["../outside", "/absolute", "src\\file", "a\0b", ".", ""]) {
    assert.throws(() => parseAnalysis(payload({ file_path: filePath })), AnalysisRejected);
  }
});

test("analysis rejects inverted ranges and nonexistent edited files", () => {
  assert.throws(
    () => parseAnalysis(payload({ line_start: 10, line_end: 2 })),
    AnalysisRejected,
  );
  assert.throws(
    () => parseAnalysis(payload(), new Set(["src/Other.ts"])),
    /not in the repository/,
  );
});

test("analysis allows new files not yet present in the checkout", () => {
  const result = parseAnalysis(
    payload({ file_path: "src/New.ts", change_type: "add" }),
    new Set(["src/Client.ts"]),
  );
  assert.equal(result.findings[0]?.file_path, "src/New.ts");
});

const baseFinding: AnalysisFinding = {
  ordinal: 1,
  file_path: "src/Client.ts",
  symbol: { class: "Client", name: "charge" },
  line_start: 12,
  line_end: 22,
  change_type: "modify",
  rationale: "reason",
  proposed_change: "change",
  diff_sketch: null,
  blast_radius: ["src/B.ts"],
  tests_affected: [],
  risk: "low",
  confidence: "high",
};
const baseRun = {
  analysis_summary: "summary",
  analysis_confidence: "high" as const,
  analysis_risk: "medium" as const,
};

test("analysis hash is order-independent and binds decision-relevant content", () => {
  const second = { ...baseFinding, ordinal: 2, file_path: "src/B.ts" };
  assert.equal(
    computeAnalysisHash(baseRun, [baseFinding, second]),
    computeAnalysisHash(baseRun, [second, baseFinding]),
  );
  assert.notEqual(
    computeAnalysisHash(baseRun, [baseFinding]),
    computeAnalysisHash(baseRun, [{ ...baseFinding, proposed_change: "different" }]),
  );
  assert.match(computeAnalysisHash(baseRun, [baseFinding]), /^[a-f0-9]{64}$/);
});
