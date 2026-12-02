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
      await banner.getByText("Action proposée : votre accord est demandé", { exact: true }).waitFor();
      assert.match(await banner.innerText(), /action sensible/i);
      assert.match(await banner.innerText(), /fs\.write/);
      assert.match(await banner.innerText(), /demo\.txt/);
      assert.ok(await banner.getByRole("button", { name: "Approuver", exact: true }).isEnabled());
      await page.getByText(/action introuvable/i).waitFor();
      await banner.getByRole("button", { name: /Refuser/ }).click();
      await banner.getByText("Action refusée", { exact: true }).waitFor();
      const result = new DatabaseSync(harness.dbPath);
      try {
        assert.equal(result.prepare("SELECT status FROM workflows WHERE id=?").get(workflowId).status, "cancelled");
        assert.equal(result.prepare("SELECT status FROM workflow_steps WHERE workflow_id=?").get(workflowId).status, "pending");
      } finally { result.close(); }
    } finally {
      await ctx.close();
    }
  });
  it("un dossier ancien incomplet empêche l'accord et reste refusable dans le bandeau", async () => {
    const db = new DatabaseSync(harness.dbPath);
    const now = new Date().toISOString();
    const expires = new Date(Date.now() + 45 * 60_000).toISOString();
    const conversation = "conversation-carnet";
    const workflow = "workflow-carnet";
    const confirm = "confirmation-carnet";
    const tool = "carnet.relire";
    const dag = [{ index: 0, tool_id: tool, args: {}, depends_on: [], description: "Relire le carnet", requires_confirm: true }];
    try {
      db.prepare("INSERT INTO tools_registry (tool_id,server_id,install_status,last_seen,created_at) VALUES(?,?,?,?,?)")
        .run(tool, "test-carnet", "ready", now, now);
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
        .run(conversation, "Archive du carnet", "direct", now, now);
      db.prepare(`INSERT INTO workflows (id,user_id,title,goal,dag_json,status,current_step,test_mode,cost_usd,created_at,confirm_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(workflow, "bibi", "Relire le carnet", "Lecture de démonstration", JSON.stringify(dag), "paused", 0, 1, 0, now, confirm);
      db.prepare(`INSERT INTO workflow_steps (id,workflow_id,step_index,tool_id,args_json,depends_on,status)
        VALUES(?,?,?,?,?,?,?)`).run("etape-carnet", workflow, 0, tool, "{}", "[]", "pending");
      db.prepare(`INSERT INTO tools_pending_confirm (id,user_id,tool_id,args_json,risk_level,reason,status,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(confirm, "bibi", tool, "{}", "low", "Dossier de démonstration incomplet", "pending", now, expires);
      db.prepare(`INSERT INTO messages (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run("message-carnet", conversation, "assistant", "codex", "Codex", 1, 0, "Demande du carnet", "done", JSON.stringify({ workflow_id: workflow }), now);
    } finally { db.close(); }

    const { ctx, page } = await harness.newPage();
    try {
      await page.getByText("Archive du carnet", { exact: true }).first().click();
      const banner = page.locator(".wf-banner").filter({ hasText: "Relire le carnet" });
      await banner.getByText(/Les détails signés de cette étape sont indisponibles/).waitFor();
      assert.equal(await banner.getByRole("button", { name: "Approuver", exact: true }).isDisabled(), true);
      const decision = page.waitForResponse((response) =>
        response.url().endsWith(`/api/workflows/${workflow}/approve`) && response.request().method() === "POST");
      await banner.getByRole("button", { name: "Refuser" }).click();
      const response = await decision;
      const body = await response.json();
      assert.equal(response.status(), 200);
      assert.equal(body.workflow.status, "cancelled", body.workflow.error);
      await banner.getByText("Action refusée", { exact: true }).waitFor();
      const result = new DatabaseSync(harness.dbPath);
      try {
        assert.equal(result.prepare("SELECT status FROM tools_pending_confirm WHERE id=?").get(confirm).status, "denied");
        assert.equal(result.prepare("SELECT status FROM workflows WHERE id=?").get(workflow).status, "cancelled");
      } finally { result.close(); }
    } finally { await ctx.close(); }
  });
});
