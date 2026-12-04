import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { E2E_DEFAULTS, seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import type { ModelProvider } from "../../src/agent/providers/types.js";
import type Anthropic from "@anthropic-ai/sdk";
import { modelCredentials } from "../../src/agent/credentials.js";
import { platformServer } from "../../src/agent/servers/platform.js";
import { McpToolbox } from "../../src/agent/toolbox.js";
import { pool } from "../../src/db.js";
import type { JobContext } from "../../src/jobs/queue.js";
import { buildApp } from "../../src/main.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { defaultPolicy } from "../../src/projects.js";
import { git } from "../../src/repo.js";
import { executeRun, verifyChange } from "../../src/runs/pipeline.js";
import { cancelRun, getRun, getRunDiff, pushPreparedRun, startFix } from "../../src/runs/service.js";
import { RunWorkspace } from "../../src/runs/workspace.js";
import type { SandboxDriver } from "../../src/sandbox/base.js";
import { encryptSecret } from "../../src/secrets.js";
import { detectToolchain } from "../../src/toolchain.js";
import { createSession } from "../../src/auth/sessions.js";
import { assertCurrentApproval, getTeamReview, submitTeamReview } from "../../src/runs/team-review.js";
import { listInbox } from "../../src/notifications/service.js";
import { chatUpdates, createChatSession, listMessages } from "../../src/chat/service.js";
import { pullRequestApprovalSchema } from "../../src/chat/tools.js";

const tag = randomUUID().slice(0, 8);
let fixture: SeedResult;
let root: string;
let remote: string;
let user: AuthenticatedUser;
let api: ReturnType<typeof buildApp> | undefined;
let sandboxes = 0;
const originalFetch = globalThis.fetch;

before(async () => {
  fixture = await seedE2E({ E2E_EMAIL: `pipeline-${tag}@example.test`, E2E_PROJECT: `Pipeline ${tag}` });
  const session = await createSession(fixture.user_id, {});
  user = { id: fixture.user_id, org_id: fixture.org_id, email: fixture.email, name: null, role: "super_admin", session_id: session.session_id };
  root = await mkdtemp(path.join(os.tmpdir(), "sdlc-pipeline-test-"));
  const source = path.join(root, "source");
  remote = path.join(root, "remote.git");
  await mkdir(source);
  await git(["init", "-q", "--bare", remote]);
  await git(["init", "-q", "-b", "main"], source);
  await writeFile(path.join(source, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  await writeFile(path.join(source, "calc.js"), "export const add = (a, b) => a - b;\n");
  await git(["add", "-A"], source);
  await git(["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "Fixture"], source);
  await git(["push", "-q", remote, "main"], source);
  globalThis.fetch = async (input) => {
    throw new Error(`Pipeline test must not contact external systems: ${new URL(input instanceof Request ? input.url : input.toString()).hostname}`);
  };
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (fixture) {
    await pool.query("DELETE FROM jobs WHERE payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE org_id = $1)", [fixture.org_id]);
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  if (api) await api.close();
  else await pool.end();
  if (root) await rm(root, { recursive: true, force: true });
});

function fixtureProvider(fixedCode: string): ModelProvider {
  let step = 0;
  return {
    id: "fake",
    async stream(turn) {
      assert.equal(turn.model, "fixture-model");
      const calls = [
        [
          { type: "tool_use" as const, id: "read", name: "get_ticket", input: {} },
          { type: "tool_use" as const, id: "toolchain", name: "get_toolchain", input: {} },
        ],
        [
          { type: "tool_use" as const, id: "edit", name: "write_file", input: { path: "calc.js", content: fixedCode } },
          { type: "tool_use" as const, id: "test", name: "write_file", input: { path: "calc.test.js", content: "import assert from 'node:assert/strict';\nimport { add } from './calc.js';\nassert.equal(add(2, 3), 5);\n" } },
        ],
        [{
          type: "tool_use" as const, id: "submit", name: "submit_fix",
          input: { commit_title: "Correct addition operation", root_cause: "The fixture subtracted instead of adding.", summary: "Implement the requested behavior.", acceptance_criteria: [{ criterion: "2 + 3 = 5", how_met: "Correct implementation and regression test.", implementation_paths: ["calc.js"], test_paths: ["calc.test.js"] }], regression_tests: ["calc.test.js"], test_instructions: "Run node --test." },
        }],
      ];
      return { content: calls[Math.min(step++, calls.length - 1)], stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } };
    },
  };
}

function fixtureDriver(directory: string, failTests = false): SandboxDriver {
  return {
    name: "fixture",
    create: async () => ({ id: `fixture-${++sandboxes}`, driver: "fixture", workdir: "/workspace" }),
    exec: async () => {
      const code = await readFile(path.join(directory, "calc.js"), "utf8");
      const passed = !failTests && code.includes("a + b");
      return { exit_code: passed ? 0 : 1, stdout: passed ? "Fixture checks passed" : "Fixture assertion failed", stderr: "", duration_seconds: 0, ok: passed };
    },
    putDirectory: async () => {},
    getDirectory: async () => {},
    destroy: async () => {},
    unavailableReason: async () => null,
  };
}

async function claimFixtureRun(runId: string): Promise<JobContext> {
  const result = await pool.query<{ id: string; lease_token: string }>(
    `UPDATE jobs SET status = 'running', locked_at = now(), lease_token = gen_random_uuid(), attempts = 1
     WHERE kind = 'fix_run' AND payload->>'run_id' = $1 RETURNING id, lease_token`, [runId],
  );
  const row = result.rows[0];
  return { job_id: Number(row.id), attempt: 1, lease_token: row.lease_token, assertLease: async () => {} };
}

test("bugs, features and enhancements reach a real local Git branch after independent checks", async () => {
  for (const kind of ["bug", "feature", "enhancement"] as const) {
    sandboxes = 0;
    const chat = await createChatSession(user);
    let sawLiveEdit = false;
    const started = await startFix(user, {
      project_id: fixture.project_id,
      chat_session_id: chat.session.id,
      model: "fixture-model",
      user_request: { title: `Implement ${kind}`, kind, description: "Make addition return the sum.", acceptance_criteria: ["2 + 3 = 5"] },
    });
    const context = await claimFixtureRun(started.run_id);
    await executeRun(started.run_id, context, {
      repositoryAccess: async () => ({ remote }),
      provider: fixtureProvider("export const add = (a, b) => a + b;\n"),
      workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
        new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), async (change) => {
          await activity?.(change);
          if (change.type === "file_changed" && change.path === "calc.js") {
            const updates = await chatUpdates(user, chat.session.id, 0, 0);
            const edit = updates.events.find((event) => event.step === "file_change");
            assert.ok(edit?.data?.diff, "Chat receives the code snapshot, not just a filename");
            assert.match(JSON.stringify(edit.data.diff), /a \+ b/);
            assert.equal((await getRun(user.org_id, runId)).status, "fixing", "The code snapshot is visible before verification or push");
            sawLiveEdit = true;
          }
        }),
    });
    const run = await getRun(user.org_id, started.run_id);
    assert.equal(run.status, "ready_for_test", run.error ?? "");
    assert.equal(sawLiveEdit, true);
    assert.equal(run.model_id, "fixture-model");
    assert.ok(run.branch?.startsWith(kind === "bug" ? "bugfix/" : "feature/"));
    assert.ok(run.branch?.includes(run.ticket.id), "The published branch contains the work item's ticket number");
    assert.ok(run.check_results.some((check) => check.name === "test" && check.status === "passed"));
    assert.equal(run.requirements_evidence.items[0].status, "evidence_recorded");
    const review = await getRunDiff(user.org_id, run.id);
    assert.equal(review.available, true, "Published runs retain their bounded review snapshot");
    assert.ok(review.diff?.files.find((file) => file.path === "calc.js")?.lines.some((line) => line.kind === "added" && line.text.includes("a + b")));
    await assert.rejects(getRunDiff(randomUUID(), run.id), /Run not found/);
    assert.ok(sandboxes >= 2, "independent verification uses a fresh sandbox");
    assert.equal((await git(["--git-dir", remote, "show", `${run.branch}:calc.js`])).trim(), "export const add = (a, b) => a + b;");
  }
  assert.equal((await git(["--git-dir", remote, "show", "main:calc.js"])).trim(), "export const add = (a, b) => a - b;", "the base branch must remain untouched");
});

test("an exact-text mismatch recovers through a revision-checked line edit, verifies and publishes", async () => {
  const fixed = "export const add = (a, b) => a + b;\n";
  const delegate = fixtureProvider(fixed);
  let step = 0;
  const provider: ModelProvider = {
    id: "fake",
    async stream(turn) {
      step++;
      if (step === 2) {
        return {
          content: [
            { type: "tool_use", id: "mismatch", name: "edit_file", input: { path: "calc.js", old_text: "1  export const add = (a, b) => a - b;", new_text: fixed } },
            { type: "tool_use", id: "recover-read", name: "read_file", input: { path: "calc.js", start_line: 1, end_line: 1 } },
          ],
          stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 },
        };
      }
      const last = turn.messages.at(-1)?.content;
      const results: Anthropic.Messages.ToolResultBlockParam[] = [];
      if (Array.isArray(last)) {
        for (const block of last) if (block.type === "tool_result") results.push(block);
      }
      if (step === 3) {
        assert.equal(results.find((block) => block.tool_use_id === "mismatch")?.is_error, true);
        const read = results.find((block) => block.tool_use_id === "recover-read");
        const revision = JSON.stringify(read?.content).match(/revision: ([a-f0-9]{64})/)?.[1];
        assert.ok(revision);
        const response = await delegate.stream(turn);
        response.content = response.content.map((block) => block.type === "tool_use" && block.id === "edit"
          ? { ...block, name: "replace_lines", input: { path: "calc.js", start_line: 1, end_line: 1, revision, new_text: fixed } }
          : block);
        return response;
      }
      if (step === 4) assert.equal(results.find((block) => block.tool_use_id === "edit")?.is_error, false);
      return delegate.stream(turn);
    },
  };
  const started = await startFix(user, {
    project_id: fixture.project_id, model: "fixture-model",
    user_request: { title: "Recover exact-text edit", kind: "bug", description: "Correct addition safely.", acceptance_criteria: ["2 + 3 = 5"] },
  });
  await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
    repositoryAccess: async () => ({ remote }), provider,
    workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
      new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
  });
  const run = await getRun(user.org_id, started.run_id);
  assert.equal(run.status, "ready_for_test", run.error ?? "");
  assert.ok(run.check_results.some((check) => check.name === "test" && check.status === "passed"));
  assert.equal(await git(["--git-dir", remote, "show", `${run.branch}:calc.js`]), fixed);
});

test("repeated edit/read loops stop early for ordinary and SDK-managed providers without publishing", async () => {
  for (const managed of [false, true]) {
    let failedEdits = 0;
    let reads = 0;
    const badInput = { path: "calc.js", old_text: "a snippet that does not exist", new_text: "replacement" };
    const provider: ModelProvider = {
      id: managed ? "copilot" : "openai_compatible",
      async stream(turn) {
        if (managed) {
          for (let index = 0; index < 5; index++) {
            const result = await turn.callTool!("edit_file", badInput);
            failedEdits++;
            await turn.onToolCall?.("edit_file", badInput, result, `bad-${index}`);
            const read = await turn.callTool!("read_file", { path: "calc.js" });
            reads++;
            await turn.onToolCall?.("read_file", { path: "calc.js" }, read, `read-${index}`);
          }
          throw new Error("SDK-managed edit loop was not stopped");
        }
        assert.ok(failedEdits < 4, "The model must stop before another request after three failed edits");
        failedEdits++;
        reads++;
        return {
          content: [
            { type: "tool_use", id: `bad-${failedEdits}`, name: "edit_file", input: badInput },
            { type: "tool_use", id: `read-${reads}`, name: "read_file", input: { path: "calc.js" } },
          ],
          stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 },
        };
      },
    };
    const refsBefore = await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/heads"]);
    const started = await startFix(user, {
      project_id: fixture.project_id, model: "fixture-model",
      user_request: { title: `Stop ${managed ? "managed" : "ordinary"} edit loop`, kind: "bug", description: "Correct addition safely." },
    });
    await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
      repositoryAccess: async () => ({ remote }), provider,
      workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
        new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
    });
    const run = await getRun(user.org_id, started.run_id);
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /calc\.js had 3 failed edits without a successful write/);
    assert.equal(failedEdits, 3);
    assert.equal(run.attempts, 1, "An edit loop must not restart with a fresh failure counter");
    assert.equal(run.commit_sha, null);
    assert.equal(await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/heads"]), refsBefore);
    const events = await pool.query<{ message: string }>("SELECT message FROM run_events WHERE run_id=$1 AND step='fixing'", [run.id]);
    assert.equal(events.rows.filter((event) => event.message.startsWith("read_file:")).length, 2);
  }
});

async function withSharedProject(
  role: AuthenticatedUser["role"],
  action: (teamUser: AuthenticatedUser, projectId: string) => Promise<void>,
): Promise<void> {
  const teamId = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Pipeline team ${tag}`])).rows[0].id;
  try {
    await pool.query("INSERT INTO team_memberships (org_id, user_id, role) VALUES ($1, $2, $3)", [teamId, user.id, role]);
    await pool.query("UPDATE auth_sessions SET active_org_id = $1 WHERE id = $2", [teamId, user.session_id]);
    const teamUser: AuthenticatedUser = { ...user, org_id: teamId, role };
    const project = await pool.query<{ id: string }>(
      `INSERT INTO projects (org_id, name, default_branch, run_config, policy, created_by_id)
       SELECT $1, name, default_branch, run_config, policy, created_by_id FROM projects WHERE id = $2 RETURNING id`,
      [teamId, fixture.project_id],
    );
    await pool.query(
      `INSERT INTO repositories (org_id, project_id, provider, url, owner, azure_project, name, branches, connection_id, scm_auth_mode)
       SELECT $1, $2, provider, url, owner, azure_project, name, branches, connection_id, scm_auth_mode FROM repositories WHERE project_id = $3`,
      [teamId, project.rows[0].id, fixture.project_id],
    );
    await action(teamUser, project.rows[0].id);
  } finally {
    await pool.query("UPDATE auth_sessions SET active_org_id = $1 WHERE id = $2", [fixture.org_id, user.session_id]);
    await pool.query("DELETE FROM jobs WHERE payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE org_id = $1)", [teamId]);
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [teamId]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [teamId]);
  }
}

test("Contributors hand off saved fixes for a Developer to review and push without rerunning the AI", async () => {
  await withSharedProject("contributor", async (teamUser, projectId) => {
    const teamId = teamUser.org_id;
    const refsBefore = await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/heads"]);
    const started = await startFix(teamUser, {
      project_id: projectId, model: "fixture-model",
      user_request: { title: "Shared team review", kind: "bug", description: "Correct addition before publishing." },
    });
    const dependencies = {
      repositoryAccess: async () => ({ remote }),
      provider: fixtureProvider("export const add = (a, b) => a + b;\n"),
      workspaceFactory: (directory: string, config: ConstructorParameters<typeof RunWorkspace>[1], protectedPaths: string[], runId: string,
        _driver: ConstructorParameters<typeof RunWorkspace>[4], activity: ConstructorParameters<typeof RunWorkspace>[5]) =>
        new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
    };
    await executeRun(started.run_id, await claimFixtureRun(started.run_id), dependencies);
    const prepared = await getRun(teamId, started.run_id);
    assert.equal(prepared.status, "prepared", prepared.error ?? "");
    assert.equal(prepared.has_saved_fix, true);
    assert.equal(prepared.branch, null);
    assert.equal(await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/heads"]), refsBefore);
    assert.ok((await listInbox(teamUser)).some((item) => item.run_id === started.run_id && item.event === "fix_prepared"));
    await assert.rejects(pushPreparedRun(teamUser, started.run_id), /Only a Solution developer/);
    await pool.query("UPDATE team_memberships SET role = 'developer' WHERE org_id = $1 AND user_id = $2", [teamId, teamUser.id]);
    const publisher: AuthenticatedUser = { ...teamUser, role: "developer" };
    await assert.rejects(pushPreparedRun(publisher, started.run_id), /explicit review approval/);
    const review = await getTeamReview(publisher, started.run_id);
    assert.ok(review.revision);
    await submitTeamReview(publisher, started.run_id, { revision: review.revision, decision: "approved" });
    await pool.query("DELETE FROM jobs WHERE kind = 'fix_run' AND payload->>'run_id' = $1", [started.run_id]);
    await pushPreparedRun(publisher, started.run_id);
    await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
      ...dependencies,
      provider: { id: "fake", async stream() { throw new Error("The AI must not run again when publishing a saved fix"); } },
    });
    const published = await getRun(teamId, started.run_id);
    assert.equal(published.status, "ready_for_test", published.error ?? "");
    assert.ok(published.branch);
    assert.notEqual(published.review_revision, review.revision);
    assert.equal((await git(["--git-dir", remote, "show", `${published.branch}:calc.js`])).trim(), "export const add = (a, b) => a + b;");
  });
});

for (const role of ["super_admin", "developer"] as const) {
  test(`${role} runs automatically push ticket-named branches and publish PR choices without creating a PR`, async () => {
    await withSharedProject(role, async (teamUser, projectId) => {
      const baseBefore = await git(["--git-dir", remote, "rev-parse", "refs/heads/main"]);
      const chat = await createChatSession(teamUser);
      const started = await startFix(teamUser, {
        project_id: projectId, model: "fixture-model", chat_session_id: chat.session.id,
        user_request: { title: `${role} feature`, kind: "feature", description: "Correct addition on a feature branch." },
      });
      await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
        repositoryAccess: async () => ({ remote }),
        provider: fixtureProvider("export const add = (a, b) => a + b;\n"),
        workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
          new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
      });
      const run = await getRun(teamUser.org_id, started.run_id);
      assert.equal(run.status, "ready_for_test", run.error ?? "");
      assert.ok(run.branch?.startsWith("feature/"));
      assert.ok(run.branch?.includes(run.ticket.id));
      assert.equal((await git(["--git-dir", remote, "rev-parse", `refs/heads/${run.branch}`])).trim(), run.commit_sha);
      assert.equal((await git(["--git-dir", remote, "show", `${run.branch}:calc.js`])).trim(), "export const add = (a, b) => a + b;");
      assert.equal(await git(["--git-dir", remote, "rev-parse", "refs/heads/main"]), baseBefore);
      assert.equal(run.pr_url, null);
      assert.equal(run.review_status, "pending");
      const message = (await listMessages(teamUser, chat.session.id)).at(-1);
      assert.match(message?.content ?? "", /Feature branch code pushed/);
      const approval = pullRequestApprovalSchema.parse(message?.data?.pull_request);
      assert.equal(approval.run_id, run.id);
      assert.equal(approval.branch, run.branch);
      assert.equal(approval.revision, run.review_revision);
      assert.ok(approval.manual_url?.includes("/compare/"));
      const review = await getTeamReview(teamUser, run.id);
      assert.equal(review.can_review, role === "super_admin");
      assert.ok(review.revision);
      await assert.rejects(assertCurrentApproval(pool, run.id, review.revision), /explicit review approval/);
      if (role === "developer") {
        await assert.rejects(submitTeamReview(teamUser, run.id, { revision: review.revision, decision: "approved" }), /cannot review/);
        return;
      }
      await submitTeamReview(teamUser, run.id, { revision: review.revision, decision: "approved" });
      const approved = await getRun(teamUser.org_id, run.id);
      assert.equal(approved.status, "ready_for_test", "Review approval alone must not create a PR");
      assert.equal(approved.pr_url, null);
      assert.equal(approved.review_status, "approved");
    });
  });
}

test("shared Superadmin automatic publication still respects project push restrictions", async () => {
  await withSharedProject("super_admin", async (teamUser, projectId) => {
    await pool.query("UPDATE projects SET policy = $2 WHERE id = $1", [projectId, JSON.stringify({ push_roles: [] })]);
    const refsBefore = await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/heads"]);
    const started = await startFix(teamUser, {
      project_id: projectId, model: "fixture-model",
      user_request: { title: "Restricted Superadmin", kind: "bug", description: "Prepare without bypassing project policy." },
    });
    await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
      repositoryAccess: async () => ({ remote }),
      provider: fixtureProvider("export const add = (a, b) => a + b;\n"),
      workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
        new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
    });
    const run = await getRun(teamUser.org_id, started.run_id);
    assert.equal(run.status, "prepared", run.error ?? "");
    assert.equal(run.has_saved_fix, true);
    assert.equal(run.branch, null);
    assert.equal(await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/heads"]), refsBefore);
  });
});

test("shared Superadmin automatic publication stops if the current role is downgraded during the fix", async () => {
  await withSharedProject("super_admin", async (teamUser, projectId) => {
    const refsBefore = await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/heads"]);
    const started = await startFix(teamUser, {
      project_id: projectId, model: "fixture-model",
      user_request: { title: "Downgraded Superadmin", kind: "bug", description: "Do not bypass review after a role change." },
    });
    const provider = fixtureProvider("export const add = (a, b) => a + b;\n");
    await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
      repositoryAccess: async () => ({ remote }),
      provider: {
        ...provider,
        async stream(turn) {
          const result = await provider.stream(turn);
          if (result.content.some((block) => block.type === "tool_use" && block.name === "submit_fix")) {
            await pool.query("UPDATE team_memberships SET role = 'contributor' WHERE org_id = $1 AND user_id = $2", [teamUser.org_id, teamUser.id]);
          }
          return result;
        },
      },
      workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
        new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
    });
    const run = await getRun(teamUser.org_id, started.run_id);
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /publishing user no longer has branch-push permission/);
    assert.equal(run.has_saved_fix, true, "Keep the saved fix available for a deliberate retry");
    assert.equal(await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", "refs/heads"]), refsBefore);
  });
});

test("failed independent checks exhaust retries without publishing a branch", async () => {
  const started = await startFix(user, {
    project_id: fixture.project_id, model: "fixture-model",
    user_request: { title: "Fail verification", kind: "bug", description: "A fixture that fails tests." },
  });
  await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
    repositoryAccess: async () => ({ remote }),
    provider: fixtureProvider("export const add = (a, b) => a + b;\n"),
    workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
      new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory, true), activity),
  });
  const run = await getRun(user.org_id, started.run_id);
  assert.equal(run.status, "failed");
  assert.match(run.error ?? "", /Checks still failing/);
  assert.equal((await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", `refs/heads/${run.branch}`])).trim(), "");
});

test("production verification rejects edit-only and commandless workspaces", async () => {
  const directory = path.join(root, "policy");
  await mkdir(directory);
  await git(["init", "-q", "-b", "main"], directory);
  await writeFile(path.join(directory, "index.html"), "<h1>Before</h1>");
  await git(["add", "-A"], directory);
  await git(["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "Fixture"], directory);
  await writeFile(path.join(directory, "index.html"), "<h1>After</h1>");
  const config = { ...detectToolchain(["index.html"]), build: null, lint: null, test: null };
  const workspace = new RunWorkspace(directory, config, [], "policy", fixtureDriver(directory));
  workspace.editOnly = true;
  const result = await verifyChange(workspace, defaultPolicy(), async () => {}, "production");
  assert.equal(result.passed, false);
  assert.ok(result.checks.some((check) => check.name === "sandbox_required" && check.status === "failed"));
  assert.ok(result.checks.some((check) => check.name === "verification_required" && check.status === "failed"));
});

test("approved PR follow-ups append to the existing branch and reject a changed review head", async () => {
  const initial = (await git(["--git-dir", remote, "rev-parse", "refs/heads/main"])).trim();
  for (const stale of [false, true]) {
    const branch = `feature/review-${stale ? "stale" : "current"}`;
    await git(["--git-dir", remote, "branch", branch, initial]);
    const target = { source_run_id: randomUUID(), branch, head_sha: initial, pr_number: 14, pr_url: "https://github.com/e2e-org/e2e-repo/pull/14" };
    const started = await startFix(user, {
      project_id: fixture.project_id, model: "fixture-model", review_target: target,
      user_request: { title: "Address PR review", kind: "bug", description: "Correct addition and add a regression test." },
    });
    let reads = 0;
    await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
      repositoryAccess: async () => ({ remote }),
      pullRequest: async () => ({
        open: true, same_repository: true, branch, base: "main",
        head_sha: stale && ++reads > 1 ? "f".repeat(40) : initial, url: target.pr_url,
      }),
      provider: fixtureProvider("export const add = (a, b) => a + b;\n"),
      workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
        new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
    });
    const run = await getRun(user.org_id, started.run_id);
    const published = (await git(["--git-dir", remote, "rev-parse", `refs/heads/${branch}`])).trim();
    if (stale) {
      assert.equal(run.status, "failed");
      assert.match(run.error ?? "", /Pull request changed since approval/);
      assert.equal(published, initial);
    } else {
      assert.equal(run.status, "pr_raised", run.error ?? "");
      assert.equal(run.pr_number, 14);
      assert.equal(run.branch, branch);
      assert.notEqual(published, initial);
      await git(["--git-dir", remote, "merge-base", "--is-ancestor", initial, published]);
    }
  }
});

test("workers resolve the requester's user-model credentials instead of losing chat authentication", async () => {
  await pool.query(
    `INSERT INTO user_model_connections (user_id, provider, api_key_ciphertext, models)
     VALUES ($1, 'anthropic', $2, ARRAY['claude-test'])`,
    [user.id, encryptSecret("fixture-anthropic-key")],
  );
  assert.deepEqual(await modelCredentials(user.id, "claude-test"), { anthropicApiKey: "fixture-anthropic-key" });
  assert.deepEqual(await modelCredentials(user.id, "copilot:fixture"), { copilotToken: "e2e-github-token" });
  assert.deepEqual(await modelCredentials(user.id, "oc:fixture"), {});
  await assert.rejects(modelCredentials(null, "copilot:fixture"), /requester is no longer available/);
});

test("project push restrictions prepare changes, and a revoked prepared-fix approver cannot publish", async () => {
  await pool.query("UPDATE projects SET policy = $2 WHERE id = $1", [fixture.project_id, JSON.stringify({ push_roles: [] })]);
  const started = await startFix(user, {
    project_id: fixture.project_id, model: "fixture-model",
    user_request: { title: "Restricted publication", kind: "bug", description: "Correct addition without bypassing project push policy." },
  });
  try {
    await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
      repositoryAccess: async () => ({ remote }),
      provider: fixtureProvider("export const add = (a, b) => a + b;\n"),
      workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
        new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
    });
    const prepared = await getRun(user.org_id, started.run_id);
    assert.equal(prepared.status, "prepared", prepared.error ?? "");
    assert.equal(prepared.has_saved_fix, true);
    assert.equal(prepared.branch, null);
    await pool.query("UPDATE projects SET policy = '{}' WHERE id = $1", [fixture.project_id]);
    await pushPreparedRun(user, prepared.id);
    await pool.query("UPDATE team_memberships SET role = 'contributor' WHERE user_id = $1 AND org_id = $2", [user.id, user.org_id]);
    let clones = 0;
    await executeRun(prepared.id, await claimFixtureRun(prepared.id), {
      repositoryAccess: async () => { clones++; return { remote }; },
    });
    const refused = await getRun(user.org_id, prepared.id);
    assert.equal(refused.status, "failed");
    assert.match(refused.error ?? "", /approver no longer has branch-push permission/);
    assert.equal(clones, 0);
  } finally {
    await pool.query("UPDATE projects SET policy = '{}' WHERE id = $1", [fixture.project_id]);
    await pool.query("UPDATE team_memberships SET role = 'super_admin' WHERE user_id = $1 AND org_id = $2", [user.id, user.org_id]);
  }
});

test("publication rechecks a project push policy changed while the model was working", async () => {
  const started = await startFix(user, {
    project_id: fixture.project_id, model: "fixture-model",
    user_request: { title: "Revoke publication in flight", kind: "bug", description: "Correct addition but do not publish after permission is removed." },
  });
  const provider = fixtureProvider("export const add = (a, b) => a + b;\n");
  try {
    await executeRun(started.run_id, await claimFixtureRun(started.run_id), {
      repositoryAccess: async () => ({ remote }),
      provider: {
        ...provider,
        async stream(turn) {
          const result = await provider.stream(turn);
          if (result.content.some((block) => block.type === "tool_use" && block.name === "submit_fix")) {
            await pool.query("UPDATE projects SET policy = $2 WHERE id = $1", [fixture.project_id, JSON.stringify({ push_roles: [] })]);
          }
          return result;
        },
      },
      workspaceFactory: (directory, config, protectedPaths, runId, _driver, activity) =>
        new RunWorkspace(directory, config, protectedPaths, runId, fixtureDriver(directory), activity),
    });
    const run = await getRun(user.org_id, started.run_id);
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /not allowed to push/);
    assert.equal((await git(["--git-dir", remote, "for-each-ref", "--format=%(refname)", `refs/heads/${run.branch}`])).trim(), "");
  } finally {
    await pool.query("UPDATE projects SET policy = '{}' WHERE id = $1", [fixture.project_id]);
  }
});

test("the chat platform tool queues direct requests with the selected model", async () => {
  const toolbox = await McpToolbox.connect([platformServer({ user, session_id: null, model: "oc:selected-model" })]);
  try {
    const result = await toolbox.call("start_fix", {
      project_name: fixture.project,
      user_request: { title: "Keep my model", kind: "enhancement", description: "Use the selected chat model for implementation." },
    });
    assert.equal(result.is_error, false, result.text);
    const started: { run_id: string } = JSON.parse(result.text);
    const run = await getRun(user.org_id, started.run_id);
    assert.equal(run.model_id, "oc:selected-model");
    assert.equal(run.ticket.source, "user_request");
    api = buildApp();
    const login = await api.inject({ method: "POST", url: "/auth/login", payload: { email: fixture.email, password: E2E_DEFAULTS.password } });
    assert.equal(login.statusCode, 200);
    const { access_token } = login.json<{ access_token: string }>();
    const headers = { authorization: `Bearer ${access_token}` };
    const detail = await api.inject({ method: "GET", url: `/runs/${started.run_id}`, headers });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json<{ model_id: string }>().model_id, "oc:selected-model");
    const list = await api.inject({ method: "GET", url: "/runs", headers });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json<{ items: Array<{ id: string; model_id: string }> }>().items.find((item) => item.id === started.run_id)?.model_id, "oc:selected-model");
    await cancelRun(user, started.run_id);
  } finally {
    await toolbox.close();
  }
});
