import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 9283, fixtureDecisions: true }); }, { timeout: 120000 });
after(async () => { await harness?.close(); });
const api = (page, path) => page.evaluate(async (url) => (await fetch(url)).json(), path);
test("L13 : vrais accords signés plan/run/courtier et Telegram sans faux bouton web", async () => {
  const { ctx, page } = await harness.newPage();
  const db = new DatabaseSync(harness.dbPath);
  try {
    await page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
    const rows = page.locator("[data-slot=list-row]");
    await rows.nth(6).waitFor();
    const card = page.locator("[data-slot=decision-card]");
    for (const kind of ["Plan", "Action"]) for (const decision of ["deny", "approve"]) {
      const title = `${kind} ${decision}`;
      const row = rows.filter({ hasText: title });
      await row.click();
      const table = kind === "Plan" ? "engine_runs" : "agentic_runs";
      const run = db.prepare(`SELECT id,confirm_id FROM ${table} WHERE goal = ?`).get(title);
      await card.getByRole("button", { name: decision === "approve" ? /^Approuver/ : "Refuser" }).click();
      await row.waitFor({ state: "detached" });
      assert.equal(db.prepare("SELECT status FROM tools_pending_confirm WHERE id = ?").get(run.confirm_id).status, decision === "approve" ? (kind === "Action" ? "used" : "approved") : "denied");
      assert.equal((await api(page, "/api/day")).to_validate.items.some(item => item.id.endsWith(run.id)), false);
      if (kind === "Action") {
        const receipt = (await api(page, `/api/agentic/runs/${run.id}`)).run.approval_receipt;
        assert.equal(receipt.decision, decision === "approve" ? "approved" : "denied");
      }
    }
    for (let n = 0; n < 2; n++) {
      await rows.filter({ hasText: "Commenter" }).first().click();
      await card.getByText(/Courtier (approve|deny)/, { exact: true }).waitFor();
      const decision = (await card.innerText()).includes("Courtier approve") ? "approve" : "deny";
      const effect = db.prepare("SELECT id FROM broker_effects WHERE payload_json LIKE ?").get(`%Courtier ${decision}%`);
      await card.getByRole("button", { name: decision === "approve" ? /^Approuver/ : "Refuser" }).click();
      await page.waitForFunction(async (id) => !(await (await fetch("/api/day")).json()).to_validate.items.some(item => item.id.endsWith(id)), effect.id);
      assert.equal(db.prepare("SELECT status FROM broker_effects WHERE id = ?").get(effect.id).status, decision === "approve" ? "approuvee" : "refusee");
    }
    await rows.filter({ hasText: "Décision réservée à Telegram" }).click();
    await card.getByText("Se décide sur Telegram", { exact: true }).waitFor();
    assert.equal(await card.getByRole("button", { name: /Approuver|Refuser/ }).count(), 0);
    assert.equal((await api(page, "/api/day")).to_validate.total, 1);
    await page.reload({ waitUntil: "networkidle" });
    assert.equal((await api(page, "/api/day")).to_validate.total, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM broker_authorizations").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM broker_effects WHERE status = 'envoyee'").get().n, 0);
    for (const conv of db.prepare("SELECT id FROM conversations WHERE title LIKE 'L13 %'").all()) {
      assert.equal((await api(page, `/api/day?conversation_id=${conv.id}`)).to_validate.total, 0);
    }
    await page.locator(".v2-side").getByRole("button", { name: /^Accueil/ }).click();
    await page.locator("[data-slot=decision-card]").getByText("Décision réservée à Telegram", { exact: true }).waitFor();
    assert.equal((await api(page, "/api/day")).budget.spent_usd, 0);
  } finally { db.close(); await ctx.close(); }
});
