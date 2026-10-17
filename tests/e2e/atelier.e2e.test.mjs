import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 9147, fixtureConnector: true }); }, { timeout: 120000 });
after(async () => { await harness?.close(); });
for (const width of [1440, 390]) test(`atelier ${width} : livraison sous la réponse, téléchargement et rechargement`, async () => {
  const { ctx, page } = await harness.newPage({ width, height: 900 });
  try {
    await page.evaluate(async () => {
      for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await fetch("/api/settings/features", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }) });
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    const box = page.locator(".bclaude__dock textarea").first();
    await box.fill(`E2E_ATELIER_PROBE corrige le devis ${width}`);
    await page.locator("input[type=file]").setInputFiles({ name: "devis.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 ancien devis") });
    await box.press("Enter");
    const link = page.getByRole("link", { name: /devis-corrige.pdf/ });
    await link.waitFor({ timeout: 10000 });
    assert.equal(await link.textContent(), "devis-corrige.pdf · PDF");
    assert.equal(await page.locator(".v2-umsg").getByRole("link", { name: /devis-corrige.pdf/ }).count(), 0);
    const response = await page.request.get(harness.baseUrl + await link.getAttribute("href"));
    assert.equal(response.status(), 200);
    assert.equal(await response.text(), "%PDF-1.7 nouveau prix 250 EUR adresse 8 rue Neuve");
    await page.reload({ waitUntil: "networkidle" });
    if (width === 390) await page.getByRole("button", { name: "Ouvrir le menu", exact: true }).click();
    await page.locator(".bclaude__side").getByText(`E2E_ATELIER_PROBE corrige le devis ${width}`, { exact: true }).click();
    await link.waitFor();
  } catch (error) {
    console.error(await page.locator("body").innerText());
    throw error;
  } finally { await ctx.close(); }
});
