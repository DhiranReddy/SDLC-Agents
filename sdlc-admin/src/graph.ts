import { Annotation, END, START, StateGraph, interrupt } from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph";

export const DEFAULT_MAX_VERIFY_ATTEMPTS = 3;

const field = <T>() =>
  Annotation<T | undefined>({
    reducer: (_previous, next) => next,
    default: () => undefined,
  });

const listField = <T>() =>
  Annotation<T[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  });

const RunStateAnnotation = Annotation.Root({
  run_id: field<string>(),
  prompt: field<string>(),
  repo_url: field<string>(),
  repo_owner: field<string>(),
  repo_name: field<string>(),
  base_branch: field<string>(),
  branch_template: field<string>(),
  workdir: field<string>(),
  head_sha: field<string>(),
  profile: field<Record<string, unknown>>(),
  tracked_files: listField<string>(),
  summary: field<string>(),
  findings: listField<Record<string, unknown>>(),
  analysis_hash: field<string>(),
  decision: field<"approved" | "rejected">(),
  approved_ids: listField<string>(),
  comment: field<string | null>(),
  changed_files: listField<string>(),
  verify_passed: field<boolean>(),
  verify_output: field<string>(),
  verify_attempts: field<number>(),
  branch: field<string>(),
  pr_url: field<string>(),
});

export type RunState = typeof RunStateAnnotation.State;
export type Node = (state: RunState) => Promise<Partial<RunState>> | Partial<RunState>;

export interface Deps {
  clone_index: Node;
  analyze: Node;
  implement: Node;
  verify: Node;
  deliver: Node;
}

function humanGate(state: RunState): Partial<RunState> {
  const raw = interrupt({
    kind: "approval_required",
    run_id: state.run_id,
    summary: state.summary,
    analysis_hash: state.analysis_hash,
    findings: state.findings,
  });
  if (!raw || typeof raw !== "object") return { decision: "rejected", approved_ids: [] };
  const decision = raw as { decision?: string; approved_ids?: string[]; comment?: string | null };
  const approvedIds = Array.isArray(decision.approved_ids) ? decision.approved_ids : [];
  return {
    decision: decision.decision === "approved" && approvedIds.length ? "approved" : "rejected",
    approved_ids: approvedIds,
    comment: decision.comment ?? null,
  };
}

function afterGate(state: RunState): "implement" | typeof END {
  return state.decision === "approved" ? "implement" : END;
}

export function approvedFindings(state: RunState): Record<string, unknown>[] {
  const approved = new Set(state.approved_ids ?? []);
  return (state.findings ?? []).filter((finding) => approved.has(String(finding.id)));
}

export function buildGraph(
  deps: Deps,
  options: {
    checkpointer?: BaseCheckpointSaver | boolean;
    maxVerifyAttempts?: number;
  } = {},
) {
  const maxAttempts = options.maxVerifyAttempts ?? DEFAULT_MAX_VERIFY_ATTEMPTS;
  const builder = createBuilder(deps, maxAttempts);
  return builder.compile(options.checkpointer === undefined ? undefined : { checkpointer: options.checkpointer });
}

function createBuilder(deps: Deps, maxAttempts: number) {
  return new StateGraph(RunStateAnnotation)
    .addNode("clone_index", deps.clone_index)
    .addNode("analyze", deps.analyze)
    .addNode("human_gate", humanGate)
    .addNode("implement", deps.implement)
    .addNode("verify", deps.verify)
    .addNode("deliver", deps.deliver)
    .addEdge(START, "clone_index")
    .addEdge("clone_index", "analyze")
    .addEdge("analyze", "human_gate")
    .addConditionalEdges("human_gate", afterGate, ["implement", END])
    .addEdge("implement", "verify")
    .addConditionalEdges(
      "verify",
      (state) => state.verify_passed || (state.verify_attempts ?? 0) >= maxAttempts
        ? "deliver"
        : "implement",
      ["implement", "deliver"],
    )
    .addEdge("deliver", END);
}
