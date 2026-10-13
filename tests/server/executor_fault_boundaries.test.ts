import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCENARIO_ENV = "BOBY_EXECUTOR_FAULT_SCENARIO";
const scenario = process.env[SCENARIO_ENV];

function cageResult(overrides: Record<string, unknown> = {}) {
  return {
    exitCode: 0,
    signal: null,
    error: null,
    timedOut: false,
    cancelled: false,
    transportUnknown: false,
    transportUnknownKind: null,
    stdout: "agent ok\n",
    stderr: "",
    invocation: "fixture",
    workspaceChanged: true,
    ...overrides,
  };
}

async function runScenario(name: string): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), `boby-executor-fault-${name}-`));
  const project = join(root, "project");
  const worktree = join(root, "worktree");
  mkdirSync(project, { mode: 0o700 });
  mkdirSync(worktree, { mode: 0o700 });
  const baseSha = "a".repeat(40);
  const headSha = "b".repeat(40);
  const branch = {
    name: "sandbox/fault-fixture",
    worktreePath: worktree,
    baseSha,
    headSha: null,
    originalBranch: "main",
    createdAt: "2026-09-03T00:00:00.000Z",
  };

  try {
    const overrides: Record<string, unknown> = {
      preflightSandboxProject: () => {},
      createSandboxWorktree: () => branch,
      autoCommitWorktree: () => {
        branch.headSha = headSha;
        return headSha;
      },
      captureHeadSha: () => headSha,
      captureDiff: () => ({ diff: "diff fixture", truncated: false }),
      captureDiffStats: () => ({ additions: 1, deletions: 0, filesChanged: 1 }),
      listChangedFiles: () => ["result.txt"],
      cleanupSandboxWorktree: () => ({ cleaned: false }),
      mergeSandboxWorktree: () => ({ merged: false, error: "non utilisé" }),
    };
    if (name === "create-fails") {
      overrides.createSandboxWorktree = () => { throw "création worktree impossible"; };
    }
    if (name === "preflight-error") {
      overrides.preflightSandboxProject = () => { throw new Error("préflight impossible"); };
    }
    if (name === "preflight-string") {
      overrides.preflightSandboxProject = () => { throw "préflight opaque"; };
    }
    if (["capture-fails", "capture-base", "capture-clean"].includes(name)) {
      overrides.captureDiff = () => { throw "capture diff impossible"; };
    }
    if (name === "capture-clean") {
      overrides.captureDiff = () => { throw new Error("capture error"); };
      overrides.cleanupSandboxWorktree = () => ({ cleaned: true });
    }
    if (["capture-base", "review-base"].includes(name)) {
      overrides.autoCommitWorktree = () => null;
      overrides.captureHeadSha = () => null;
    }
    if (name === "agent-fails-cleanup") {
      overrides.cleanupSandboxWorktree = () => ({ cleaned: false, error: "cleanup agent impossible" });
    }
    if (name === "empty-cleanup" || name === "empty-cleanup-default" || name === "empty-base-clean") {
      overrides.listChangedFiles = () => [];
      if (name === "empty-cleanup") {
        overrides.cleanupSandboxWorktree = () => ({ cleaned: false, error: "cleanup vide impossible" });
      }
      if (name === "empty-base-clean") {
        overrides.autoCommitWorktree = () => null;
        overrides.captureHeadSha = () => null;
        overrides.cleanupSandboxWorktree = () => ({ cleaned: true });
      }
    }
    if (name === "review-base") {
      overrides.cleanupSandboxWorktree = () => ({ cleaned: false, error: "cleanup revue impossible" });
    }
    mock.module(new URL("../../src/server/sandbox/git_sandbox.ts", import.meta.url).href, {
      namedExports: overrides,
    });

    const database = await import("../../src/server/db.ts");
    const executor = await import("../../src/server/executor.ts");
    const conversation = database.createConversation(`fault ${name}`, "direct");
    const workOrder = database.insertWorkOrder(conversation.id, {
      project_name: "fixture",
      project_path: project,
      goal: `fault ${name}`,
      executor: name === "review-fails-claude" ? "claude-code" : "codex",
      tasks: ["tester"],
      constraints: ["local"],
      files_to_create: ["result.txt"],
      files_to_modify: [],
      acceptance_criteria: ["résultat"],
      risk_level: "low",
      requires_human_approval: true,
      isolation: "sandbox",
    });
    assert.equal(database.decideWorkOrder(workOrder.id, "approved"), true);
    executor.addAllowedRoot(project);
    executor.setAutoVerify(name !== "capture-fails" && name !== "create-fails");
    let cancelBeforeReview = name === "review-aborted";
    let reviewerCalls = 0;
    const emit = (event: Record<string, unknown>) => {
      if (
        cancelBeforeReview && event.type === "executor.log" &&
        typeof event.line === "string" && event.line.startsWith("Sandbox : worktree")
      ) {
        cancelBeforeReview = false;
        executor.cancelExecution(String(event.runId));
      }
    };
    const runCage = async (options: Record<string, unknown>) => {
      if (options.kind === "agent") {
        (options.onStdout as ((chunk: string) => void) | undefined)?.("sortie agent\n");
        (options.onStderr as ((chunk: string) => void) | undefined)?.("erreur agent\n");
        if (name === "agent-fails-cleanup" || name === "agent-fails-cleanup-default") {
          return cageResult({ exitCode: 3 });
        }
        return cageResult();
      }
      reviewerCalls += 1;
      if (name === "review-throws-string") throw "review opaque";
      if (["review-fails", "review-base", "review-fails-claude"].includes(name)) {
        const row = database.db.prepare(
          "SELECT id FROM executor_runs WHERE work_order_id=? ORDER BY created_at DESC LIMIT 1",
        ).get(workOrder.id) as { id: string };
        if (name === "review-fails") database.updateRun(row.id, { sandbox_json: null });
        return cageResult({
          exitCode: 7,
          signal: name === "review-fails" ? "SIGTERM" : null,
          error: name === "review-fails" ? new Error("reviewer cassé") : null,
          timedOut: name === "review-fails",
          cancelled: name === "review-fails",
          transportUnknown: name === "review-fails",
        });
      }
      return cageResult({ stdout: "VERDICT: PASS\n" });
    };
    const started = await executor.startExecution(workOrder.id, emit, {
      preflightCage: async () => ({ ok: true, probes: [] }),
      runCage,
    });
    if (name === "preflight-error" || name === "preflight-string") {
      assert.equal(started.ok, false);
      assert.match(started.error ?? "", /préflight Git refusé.*préflight (impossible|opaque)/u);
      return;
    }
    assert.equal(started.ok, true, started.error);
    assert.ok(started.run);
    await executor.awaitActiveRunsDrain();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const finished = database.getRun(started.run.id);
    if (name === "empty-base-clean") {
      assert.equal(finished?.status, "done", JSON.stringify(finished));
      assert.equal(finished?.sandbox_json, null);
      return;
    }
    assert.equal(finished?.status, "error", JSON.stringify(finished));
    if (name === "create-fails" || name === "capture-clean") {
      assert.equal(finished?.sandbox_json, null);
    } else {
      const state = executor.getSandboxState(started.run.id);
      assert.equal(state?.quarantined, true, JSON.stringify(state));
      assert.match(state?.quarantineReason ?? "", /impossible|annulée|reviewer|nettoyage/u);
    }
    if (name === "review-aborted") assert.equal(reviewerCalls, 0);
    if (name.startsWith("review-")) assert.equal(reviewerCalls, name === "review-aborted" ? 0 : 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (scenario) {
  test(`executor fault: ${scenario}`, async () => {
    await runScenario(scenario);
  });
} else {
  test("l'exécuteur met en quarantaine chaque faute de worktree et de revue", () => {
    const file = fileURLToPath(import.meta.url);
    for (const name of [
      "create-fails",
      "preflight-error",
      "preflight-string",
      "agent-fails-cleanup",
      "agent-fails-cleanup-default",
      "empty-cleanup",
      "empty-cleanup-default",
      "empty-base-clean",
      "capture-fails",
      "capture-base",
      "capture-clean",
      "review-aborted",
      "review-fails",
      "review-throws-string",
      "review-base",
      "review-fails-claude",
    ]) {
      const childRoot = mkdtempSync(join(tmpdir(), `boby-executor-child-${name}-`));
      try {
        const child = spawnSync(process.execPath, [
          "--experimental-test-module-mocks",
          "--experimental-strip-types",
          file,
        ], {
          cwd: process.cwd(),
          encoding: "utf8",
          timeout: 20_000,
          env: {
            ...process.env,
            [SCENARIO_ENV]: name,
            NODE_ENV: "test",
            BOBY_DB_PATH: join(childRoot, "executor.sqlite"),
            BOBY_LOG_DIR: join(childRoot, "logs"),
            BOBY_AUDIT_JSONL_PATH: join(childRoot, "audit.jsonl"),
            BOBY_KEYCHAIN_FILE: join(childRoot, "keychain.json"),
            BOBY_GATEWAY_MASTER_KEY: "boby-executor-fault-key-never-production-0001",
          },
        });
        assert.equal(
          child.status,
          0,
          `${name} a échoué\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`,
        );
      } finally {
        rmSync(childRoot, { recursive: true, force: true });
      }
    }
  });
}
