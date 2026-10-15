import "../test_helpers/force_test_db.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConversation, db, setSetting } from "../db.ts";
import { runEngine } from "./run_engine.ts";
import { closeEngineAdmissions, getActiveEngineExecutionCount, awaitEngineExecutionDrain } from "./runtime.ts";

test("la clôture pendant VERIFY termine le moteur sans collecte ni proposition", async () => {
  setSetting("engine.plan_approval.enabled", "false");
  setSetting("engine.verify.enabled", "true");
  setSetting("engine.review.enabled", "false");
  const root = mkdtempSync(join(tmpdir(), "boby-engine-shutdown-delivery-"));
  const projectId = "shutdown-delivery";
  const ts = new Date().toISOString();
  db.prepare(`INSERT INTO projects (id,name,root_path,color,created_at,updated_at,slug,repo_path)
    VALUES (?,?,?,?,?,?,?,?)`).run(projectId, projectId, null, "#fff", ts, ts, projectId, root);
  let collected = false;
  try {
    const conv = createConversation("qualification arrêt", "projet", null);
    const run = await runEngine({
      goal: "produire result.txt", conversationId: conv.id, emit: () => undefined,
      driver: {
        model: "fixture",
        complete: async () => {
          writeFileSync(join(root, "result.txt"), "résultat\n");
          return { content: "terminé", thinking: "", tool_calls: [], finish_reason: "stop" };
        },
      },
      workspaceProvider: async () => ({ projectId, slug: projectId, repoPath: root,
        targetRepoPath: root, baseRef: "0".repeat(40), created: false }),
      workspacePreflight: async () => ({ clean: true, entries: [], summary: "fixture" }),
      verifyRunner: async (_repo, signal) => {
        assert.equal(getActiveEngineExecutionCount(), 1);
        closeEngineAdmissions();
        assert.equal(signal?.aborted, false, "la taint ne force pas l'annulation active");
        return { ran: false, ok: false, command: "npm test", cwd: root,
          summary: "disparition des ressources non prouvée", isolated: true,
          exitCode: null, signal: null, timedOut: false, stdout: "", stderr: "",
          stdoutTruncated: false, stderrTruncated: false, durationMs: null };
      },
      diffCollector: async () => {
        collected = true;
        return "diff --git a/result.txt b/result.txt\nnew file mode 100644\n--- /dev/null\n+++ b/result.txt\n@@ -0,0 +1 @@\n+résultat\n";
      },
    });
    assert.equal(collected, false, "aucune collecte après clôture des admissions");
    assert.equal(run.status, "aborted", "coupée par l'extinction, pas en échec");
    assert.equal(run.patch_proposal_id, null);
    assert.ok(run.finished_at);
    await awaitEngineExecutionDrain();
    assert.equal(getActiveEngineExecutionCount(), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
