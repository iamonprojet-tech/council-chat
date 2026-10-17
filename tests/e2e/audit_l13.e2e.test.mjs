import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { hashSteps } from "../../src/server/workflows/proposal.ts";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => {
  harness = await startHarness({ port: 9083, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath);
  try {
    const at = new Date().toISOString();
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("l13-chat", "Décisions de test", "direct", at, at);
    db.prepare("INSERT INTO approvals(id,kind,ref_id,subject,payload_json,status,created_at) VALUES(?,?,?,?,?,?,?)")
      .run("l13-question", "question", "l13-chat", "Quel jour pour le chantier ?", JSON.stringify({ conversation_id: "l13-chat", question: "Quel jour pour le chantier ?", options: ["Lundi", "Mardi"] }), "pending", at);
    for (const id of ["approve", "deny"]) {
      db.prepare(`INSERT INTO workflows (id,user_id,title,goal,dag_json,status,current_step,test_mode,cost_usd,created_at,payload_sha256,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(`l13-${id}`, "bibi", `Proposition ${id}`, "Vérification locale sans action externe", "[]", "pending_approval", 0, 1, 0, at, hashSteps([]), new Date(Date.now() + 3600000).toISOString());
      db.prepare(`INSERT INTO messages (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run(`l13-msg-${id}`, "l13-chat", "assistant", "codex", "Codex", 1, 0, `Proposition ${id}`, "done", JSON.stringify({ workflow_id: `l13-${id}`, workflow_payload_sha256: hashSteps([]) }), at);
    }
  } finally { db.close(); }
}, { timeout: 120000 });
after(async () => { await harness?.close(); });
const api = (page, url, body) => page.evaluate(async ([url, body]) => (await fetch(url, body ? {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
} : undefined)).json(), [url, body]);
async function nav(page, label) {
  if (await page.getByRole("button", { name: "Ouvrir le menu", exact: true }).isVisible()) await page.getByRole("button", { name: "Ouvrir le menu", exact: true }).click();
  await page.locator(".v2-side").getByRole("button", { name: label }).click();
}
test("L13 : file unique, réponse et décisions persistées avec les vrais services", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await api(page, "/api/settings/features", { key, value: true });
    await page.reload({ waitUntil: "networkidle" });
    await nav(page, /^À valider/);
    await page.locator("[data-slot=list-row]").first().waitFor();
    const out = process.env.L13_CAPTURES;
    if (out) {
      mkdirSync(out, { recursive: true });
      for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height });
        if ((await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"))) !== (theme === "dark")) {
          await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
        }
        await page.screenshot({ path: join(out, `${process.env.L13_PHASE ?? "apres"}-${theme}-${width}x${height}.png`), animations: "disabled" });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(await page.getByRole("tab", { name: "Propositions", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Propositions", exact: true }).count(), 0);
    const row = (text) => page.locator("[data-slot=list-row]", { hasText: text });
    await row("Quel jour").click();
    await page.getByRole("button", { name: /Lundi$/ }).click();
    await row("Quel jour").waitFor({ state: "detached" });
    assert.equal((await api(page, "/api/questions?status=answered")).questions[0].answer, "Lundi");
    for (const [id, action, status] of [["deny", "Refuser", "cancelled"], ["approve", "Approuver", "done"]]) {
      await row(`Proposition ${id}`).click();
      await page.getByRole("button", { name: new RegExp(`^${action}`) }).click();
      await row(`Proposition ${id}`).waitFor({ state: "detached" });
      assert.equal((await api(page, `/api/workflows/l13-${id}`)).workflow.status, status);
    }
    assert.equal((await api(page, "/api/day")).to_validate.total, 0);
    await nav(page, /^Accueil/);
    await page.reload({ waitUntil: "networkidle" });
    assert.equal((await api(page, "/api/day")).to_validate.total, 0);
    await nav(page, /^À valider/);
    assert.equal(await page.locator("[data-slot=list-row]").count(), 0);
    await page.getByText("Décisions de test", { exact: true }).first().click();
    await page.getByText(/Workflow rejeté/).waitFor();
    await page.getByText(/Workflow exécuté avec succès/).waitFor();
  } catch (e) { if (process.env.L13_CAPTURES) await page.screenshot({ path: join(process.env.L13_CAPTURES, "failure.png") }); throw e; } finally { await ctx.close(); }
});
