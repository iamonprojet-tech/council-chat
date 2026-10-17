import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 9205, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
test("provenance de réponse, coût SDK distinct de la facture, après rechargement", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await page.evaluate(async () => {
      for (const key of ["ui.v2.enabled", "ui.v3.enabled", "ui.expert.enabled"]) await fetch("/api/settings/features", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }) });
      await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Provenance de la réponse", mode: "direct" }) });
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Provenance de la réponse", { exact: true }).click();
    const box = page.locator(".bclaude__dock textarea").first();
    await box.fill("E2E_PROVENANCE_PROBE"); await box.press("Enter");
    await page.waitForFunction(() => document.querySelector('.v2-thread')?.textContent?.includes("Réponse locale"));
    await page.waitForTimeout(300);
    const detail = page.locator(".reply-provenance");
    if (await detail.count()) await detail.locator("summary").click();
    const output = process.env.BOBY_AUDIT_CAPTURES;
    if (output) {
      mkdirSync(output, { recursive: true });
      for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height });
        const dark = await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"));
        if (dark !== (theme === "dark")) await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
        await page.waitForTimeout(350);
        await page.screenshot({ path: join(output, `${theme}-${width}x${height}.png`), animations: "disabled" });
      }
    }
    assert.match(await detail.textContent(), /Envoyé : sonnet.*Retourné : claude-sonnet-4-5-20250929/s);
    assert.match(await detail.textContent(), /Coût facturé mesuré : inconnu.*Estimation du logiciel fournisseur : moins de 0,01\s*\$ estimé/s);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("E2E_PROVENANCE_PROBE", { exact: true }).click();
    await detail.locator("summary").click();
    assert.match(await detail.textContent(), /Jetons d’entrée : 10.*Sortie : 4/s);
  } finally { await ctx.close(); }
});
