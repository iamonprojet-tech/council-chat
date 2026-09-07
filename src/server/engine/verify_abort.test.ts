import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { VerifyResult } from "./verify_step.ts";

const root = mkdtempSync(join(tmpdir(), "boby-verify-abort-"));
process.env.BOBY_DB_PATH = join(root, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(root, "data");
after(() => rmSync(root, { recursive: true, force: true }));

const { createConversation, db, setSetting } = await import("../db.ts");
const { runEngine } = await import("./run_engine.ts");

test("une interruption pendant VERIFY interdit le reçu vert et la livraison", async () => {
  setSetting("engine.plan_approval.enabled", "false");
  setSetting("engine.verify.enabled", "true");
  setSetting("engine.review.enabled", "false");
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO projects (id,name,color,created_at,updated_at,slug,repo_path) VALUES (?,?,?,?,?,?,?)",
  ).run("verify-abort", "verify-abort", "#fff", now, now, "verify-abort", root);
  writeFileSync(join(root, "a.txt"), "contenu stable\n");
  const conversation = createConversation("interruption verify", "projet", null);
  const controller = new AbortController();
  let verifies = 0;
  let collections = 0;
  const run = await runEngine({
    goal: "prépare le fichier de démonstration",
    conversationId: conversation.id,
    signal: controller.signal,
    emit: () => undefined,
    participants: [],
    driver: {
      model: "mock-verify-abort",
      complete: async () => ({
        content: "travail terminé", thinking: "", tool_calls: [], finish_reason: "stop",
      }),
    },
    workspaceProvider: async () => ({
      projectId: "verify-abort", slug: "verify-abort", repoPath: root,
      targetRepoPath: root, baseRef: "HEAD", created: true,
    }),
    verifyRunner: async (): Promise<VerifyResult> => {
      verifies += 1;
      controller.abort();
      return {
        ran: true, command: "npm test --silent", cwd: root, ok: true,
        summary: "vert reçu pendant interruption", isolated: true,
        exitCode: 0, signal: null, timedOut: false, stdout: "", stderr: "",
        stdoutTruncated: false, stderrTruncated: false, durationMs: 1,
      };
    },
    diffCollector: async () => {
      collections += 1;
      return "diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+contenu stable\n";
    },
  });
  assert.equal(verifies, 1, "le test doit traverser VERIFY");
  assert.equal(run.status, "aborted");
  assert.equal(run.phase, "verify");
  assert.equal(collections, 0, "aucune collecte après interruption");
  assert.equal(run.patch_proposal_id, null);
  const receipts = db.prepare(
    "SELECT payload_json FROM audit_events WHERE kind=? AND json_extract(payload_json,'$.run_id')=?",
  ).all("engine.verify_outcome", run.id) as { payload_json: string }[];
  assert.equal(receipts.some((row) => JSON.parse(row.payload_json).verification === "verified"), false);
});
