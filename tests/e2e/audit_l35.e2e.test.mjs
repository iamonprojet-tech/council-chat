import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 9105, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });

test("équipe périmée : aucun appel, repli affiché, disponibilité relue", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    const conversation = await page.evaluate(async () => {
      for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await fetch("/api/settings/features", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }),
      });
      return (await fetch("/api/conversations", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Comparer les devis", mode: "debate" }),
      })).json();
    });
    let stale = true;
    await page.route("**/api/connectors", async route => {
      if (!stale) return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      const claude = body.connectors.find(c => c.id === "claude");
      body.connectors = [claude, { ...claude, id: "codex", displayName: "Codex" }];
      await route.fulfill({ response, json: body });
    });
    const events = [];
    page.on("websocket", ws => {
      ws.on("framesent", ({ payload }) => { if (JSON.parse(String(payload)).type === "send") stale = false; });
      ws.on("framereceived", ({ payload }) => { events.push(JSON.parse(String(payload))); });
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Comparer les devis", { exact: true }).click();
    const box = page.locator(".bclaude__dock textarea").first();
    await box.fill("Comparer les devis");
    await box.press("Enter");
    const confirmation = page.getByRole("dialog");
    if (await confirmation.count()) await confirmation.getByRole("button", { name: /Envoyer|Continuer|Confirmer/ }).click();
    await page.waitForFunction(() => document.querySelector('button[aria-label="Arrêter"]') === null);
    for (let i = 0; i < 100 && !events.some(e => e.type === "turn.complete"); i++) await page.waitForTimeout(50);
    assert.ok(events.some(e => e.type === "turn.complete"));
    const output = process.env.BOBY_AUDIT_CAPTURES;
    if (output) {
      mkdirSync(output, { recursive: true });
      for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height });
        const dark = await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"));
        if (dark !== (theme === "dark")) await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
        await page.waitForTimeout(350); // Laisser finir le changement de disposition mobile.
        await page.screenshot({ path: join(output, `${theme}-${width}x${height}.png`), animations: "disabled" });
      }
    }
    assert.equal(events.some(e => e.type === "round.start"), false, "pas même de premier appel");
    assert.ok(events.some(e => e.type === "error" && /Chacun répond/.test(e.message)), "repli proposé sans envoi automatique");
    const messages = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`)).json()).messages, conversation.id);
    assert.equal(messages.some(m => m.role === "assistant"), false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: /Débat ·/ }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll(".v2-route").length > 0 && [...document.querySelectorAll(".v2-route")].every(el => !el.textContent?.includes("Codex")));
    await page.getByText(/Chacun répond.*seule IA disponible/).first().waitFor();
    await page.getByRole("button", { name: /Débat ·/ }).click();
    await page.getByRole("button", { name: "Mode et réglages" }).click();
    await page.getByRole("group", { name: "Mode de session" }).getByRole("button", { name: /Chacun répond/ }).click();
    await box.fill("Comparer les devis");
    await box.press("Enter");
    await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor();
    assert.equal(events.filter(e => e.type === "message.created" && e.message.role === "assistant").length, 1, "le choix explicite lance une seule réponse");
  } finally { await ctx.close(); }
});
