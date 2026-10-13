import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { hashSteps } from "../../src/server/workflows/proposal.ts";
import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8818 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("gate 99 — validation humaine d'un workflow dans le chat", () => {
  it("affiche la preuve, les détails, l'erreur et permet un refus réel", async () => {
    const db = new DatabaseSync(harness.dbPath);
    const now = new Date().toISOString();
    const expires = new Date(Date.now() + 45 * 60_000).toISOString();
    const conversationId = "coverage-workflow-conv";
    const workflowId = "coverage-workflow";
    const steps = [{ step: 0, tool_id: "fs.write", args: { path: "demo.txt", _requires_confirm: true }, depends_on: [] }];
    const dag = [{ index: 0, tool_id: "fs.write", args: steps[0].args, depends_on: [], description: "Écrire demo.txt", requires_confirm: true }];
    const hash = hashSteps(steps);
    try {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
        .run(conversationId, "Couverture workflow", "direct", now, now);
      db.prepare(`INSERT INTO workflows
        (id,user_id,title,goal,dag_json,status,current_step,test_mode,cost_usd,created_at,payload_sha256,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(workflowId, "bibi", "Écrire une preuve", "Créer demo.txt", JSON.stringify(dag), "pending_approval", 0, 1, 0, now, hash, expires);
      db.prepare(`INSERT INTO workflow_steps
        (id,workflow_id,step_index,tool_id,args_json,depends_on,status)
        VALUES(?,?,?,?,?,?,?)`)
        .run("coverage-step", workflowId, 0, "fs.write", JSON.stringify(steps[0].args), "[]", "pending");
      const meta = JSON.stringify({
        workflow_id: workflowId,
        workflow_summary: "Créer demo.txt",
        workflow_n_steps: 1,
        workflow_payload_sha256: hash,
        workflow_expires_at: expires,
      });
      db.prepare(`INSERT INTO messages
        (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run("coverage-message", conversationId, "assistant", "codex", "Codex", 1, 0, "Proposition prête", "done", meta, now);
      db.prepare(`INSERT INTO messages
        (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run("coverage-message-missing", conversationId, "assistant", "codex", "Codex", 1, 0, "Proposition absente", "done", JSON.stringify({ workflow_id: "workflow-missing" }), new Date(Date.now() + 1).toISOString());
    } finally {
      db.close();
    }

    const { ctx, page } = await harness.newPage();
    try {
      await page.getByText("Couverture workflow", { exact: true }).first().click();
      const banner = page.locator(".wf-banner").filter({ hasText: "Écrire une preuve" });
      await banner.waitFor();
      assert.match(await banner.innerText(), /attente d.approbation/i);
      assert.match(await banner.innerText(), /action sensible/i);
      await banner.getByRole("button", { name: /Détails/ }).click();
      assert.match(await banner.innerText(), /fs\.write/);
      await page.getByText(/workflow introuvable/i).waitFor();
      await banner.getByRole("button", { name: /Refuser/ }).click();
      await page.getByText(/Workflow rejeté/i).waitFor();
    } finally {
      await ctx.close();
    }
  });
});
