import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 9206, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
test("modèle sélectionné : repère distinct, alias inconnu et modèle transmis exact", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await page.evaluate(async () => {
      for (const key of ["ui.v2.enabled", "ui.v3.enabled", "ui.expert.enabled"]) await fetch("/api/settings/features", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }) });
      await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Comparer les modèles", mode: "direct" }) });
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Comparer les modèles", { exact: true }).click();
    const box = page.locator(".bclaude__dock textarea").first();
    await box.fill("Comparer deux devis");
    const route = page.locator(".v2-route");
    assert.match(await route.getAttribute("aria-label"), /abonnement.*coût non mesuré/);
    await route.click();
    await page.getByLabel("Modèle de Claude", { exact: true }).selectOption("claude-opus-5-5");
    await page.keyboard.press("Escape");
    const opus = await route.getAttribute("aria-label");
    assert.match(opus, /repère API.*0,0140/);
    await route.click();
    await page.getByLabel("Modèle de Claude", { exact: true }).selectOption("claude-sonnet-5-5");
    await page.keyboard.press("Escape");
    const sonnet = await route.getAttribute("aria-label");
    assert.match(sonnet, /repère API.*0,0070/);
    assert.notEqual(opus, sonnet);
    await page.getByText(/^Base du coût :/).click();
    const output = process.env.BOBY_AUDIT_CAPTURES;
    if (output) {
      mkdirSync(output, { recursive: true });
      for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height });
        const dark = await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"));
        if (dark !== (theme === "dark")) await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
        await page.waitForTimeout(350);
        assert.ok(await route.evaluate(el => el.getBoundingClientRect().right <= window.innerWidth), "sélecteur sans débordement");
        await page.screenshot({ path: join(output, `${theme}-${width}x${height}.png`), animations: "disabled" });
      }
    }
    await box.press("Enter");
    await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor();
    for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height });
      const dark = await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"));
      if (dark !== (theme === "dark")) await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
      assert.ok(await box.evaluate(el => el.getBoundingClientRect().width > 100), "la saisie reste visible après une réponse");
      await box.fill("Préciser la comparaison");
      if (output) await page.screenshot({ path: join(output, `reponse-${theme}-${width}x${height}.png`), animations: "disabled" });
    }
    await page.locator(".reply-provenance summary").click();
    assert.match(await page.locator(".reply-provenance").textContent(), /Choisi : claude-sonnet-5-5.*Envoyé : claude-sonnet-5-5/s);
  } finally { await ctx.close(); }
});
