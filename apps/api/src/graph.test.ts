import assert from "node:assert/strict";
import { Command, MemorySaver } from "@langchain/langgraph";
import test from "node:test";
import { approvedFindings, buildGraph, type Deps } from "./graph.js";

const findings = [
  { id: "f1", file_path: "a.ts", change_type: "modify" },
  { id: "f2", file_path: "b.ts", change_type: "add" },
];

test("workflow pauses for human approval and applies only approved findings", async () => {
  const calls: string[] = [];
  let implemented: string[] = [];
  const deps: Deps = {
    clone_index: () => { calls.push("clone_index"); return { head_sha: "a".repeat(40) }; },
    analyze: () => { calls.push("analyze"); return { summary: "change", findings, analysis_hash: "h".repeat(64) }; },
    implement: (state) => {
      calls.push("implement");
      implemented = approvedFindings(state).map(({ id }) => String(id));
      return {};
    },
    verify: (state) => {
      calls.push("verify");
      return { verify_passed: true, verify_attempts: (state.verify_attempts ?? 0) + 1 };
    },
    deliver: () => { calls.push("deliver"); return { pr_url: "https://github.com/o/r/pull/1" }; },
  };
  const checkpointer = new MemorySaver();
  const graph = buildGraph(deps, { checkpointer });
  const config = { configurable: { thread_id: "approval-test" } };
  const paused = await graph.invoke({ run_id: "r1", prompt: "make a change" }, config);
  assert.deepEqual(calls, ["clone_index", "analyze"]);
  assert.ok("__interrupt__" in paused);

  const resumedGraph = buildGraph(deps, { checkpointer });
  const finished = await resumedGraph.invoke(
    new Command({ resume: { decision: "approved", approved_ids: ["f2"] } }),
    config,
  );
  assert.deepEqual(implemented, ["f2"]);
  assert.equal(finished.pr_url, "https://github.com/o/r/pull/1");
});

test("workflow rejection cannot reach implementation or delivery", async () => {
  const calls: string[] = [];
  const deps: Deps = {
    clone_index: () => { calls.push("clone_index"); return {}; },
    analyze: () => { calls.push("analyze"); return { findings }; },
    implement: () => { calls.push("implement"); return {}; },
    verify: () => { calls.push("verify"); return { verify_passed: true }; },
    deliver: () => { calls.push("deliver"); return {}; },
  };
  const graph = buildGraph(deps, { checkpointer: new MemorySaver() });
  const config = { configurable: { thread_id: "rejection-test" } };
  await graph.invoke({ run_id: "r2", prompt: "make a change" }, config);
  await graph.invoke(new Command({ resume: { decision: "rejected" } }), config);
  assert.deepEqual(calls, ["clone_index", "analyze"]);
});
