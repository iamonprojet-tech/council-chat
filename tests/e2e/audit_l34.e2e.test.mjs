// Parcours réel isolé, fournisseur local de L33 ; métadonnées et téléchargement persistants.
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 9104, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
const box = (p) => p.locator(".bclaude__dock textarea").first();
async function capture(page) {
  if (!process.env.AUDIT_CAPTURE_DIR) return;
  mkdirSync(process.env.AUDIT_CAPTURE_DIR, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(350);
    for (const theme of ["light", "dark"]) {
      if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme) await page.getByRole("button", { name: /Passer en thème/ }).click();
      await page.screenshot({ animations: "disabled", path: join(process.env.AUDIT_CAPTURE_DIR, `${process.env.AUDIT_STAGE ?? "apres"}-${theme}-${width}x${height}.png`) });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
test("L34 : chaque fichier reste au bon message, reload et autre discussion sans fuite", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await page.evaluate(async () => {
      for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await fetch("/api/settings/features", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }),
      });
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await box(page).fill("E2E_ATTACHMENT_PROBE Première facture");
    await page.locator("input[type=file]").setInputFiles({ name: "facture-A.txt", mimeType: "text/plain", buffer: Buffer.from("Total facture : 731 euros") });
    await box(page).press("Enter");
    await page.getByText("Montant lu dans le document : 731 euros.", { exact: true }).waitFor();
    if (process.env.AUDIT_STAGE === "avant") await capture(page);
    const first = page.locator(".v2-umsg").filter({ hasText: "Première facture" });
    // Les liens arrivent par une lecture séparée (/files), après la réponse affichée.
    await first.getByRole("link", { name: /facture-A.txt/ }).waitFor();
    assert.equal(await first.getByRole("link", { name: /facture-A.txt/ }).count(), 1);
    await first.getByText("· Texte", { exact: false }).waitFor();
    if (process.env.AUDIT_STAGE !== "avant") await capture(page);
    const href = await first.getByRole("link", { name: /facture-A.txt/ }).getAttribute("href");
    const response = await page.request.get(harness.baseUrl + href);
    assert.equal(response.status(), 200);
    assert.equal(await response.text(), "Total facture : 731 euros");
    assert.match(response.headers()["content-disposition"], /^attachment;/);
    await page.getByRole("button", { name: "Envoyer", exact: true }).waitFor();
    await box(page).fill("E2E_ATTACHMENT_PROBE Deuxième facture");
    await page.locator("input[type=file]").setInputFiles({ name: "facture-B.txt", mimeType: "text/plain", buffer: Buffer.from("Total facture : 852 euros") });
    await page.getByRole("button", { name: "Retirer facture-B.txt" }).waitFor();
    await box(page).press("Enter");
    await page.getByText("Montant lu dans le document : 852 euros.", { exact: true }).waitFor();
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("E2E_ATTACHMENT_PROBE Première facture", { exact: true }).click();
    await first.getByRole("link", { name: /facture-A.txt/ }).waitFor();
    assert.equal(await first.getByRole("link", { name: /facture-B.txt/ }).count(), 0);
    const second = page.locator(".v2-umsg").filter({ hasText: "Deuxième facture" });
    await second.getByRole("link", { name: /facture-B.txt/ }).waitFor();
    assert.equal(await second.getByRole("link", { name: /facture-A.txt/ }).count(), 0);
    const other = await page.evaluate(async () => (await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Autre dossier", mode: "direct" }) })).json());
    assert.equal((await page.request.get(harness.baseUrl + href.replace(/conversations\/[^/]+/, `conversations/${other.id}`))).status(), 404);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Autre dossier", { exact: true }).click();
    await first.waitFor({ state: "detached" }); // l'ancien fil a bien quitté l'écran
    assert.equal(await page.getByRole("link", { name: /facture-[AB].txt/ }).count(), 0);
    await page.locator(".bclaude__side").getByText("E2E_ATTACHMENT_PROBE Première facture", { exact: true }).click();
    await first.getByRole("link", { name: /facture-A.txt/ }).waitFor();
    // Une panne de rafraîchissement ne supprime pas les liens déjà connus du même fil.
    await page.route("**/api/conversations/*/files", (route) => route.fulfill({ status: 503, json: {} }));
    await box(page).fill("Vérification de la conservation des liens");
    await box(page).press("Enter");
    await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor();
    await page.waitForLoadState("networkidle");
    assert.equal(await first.getByRole("link", { name: /facture-A.txt/ }).count(), 1);
    await page.unroute("**/api/conversations/*/files");
    // Une liste ancienne qui répond après le changement de fil ne doit pas contaminer l'autre.
    let release;
    const wait = new Promise((r) => { release = r; });
    await page.route("**/api/conversations/*/files", async (route) => { await wait; await route.continue().catch(() => {}); });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".bclaude__side").getByText("Autre dossier", { exact: true }).click();
    await first.waitFor({ state: "detached" });
    release();
    await page.waitForLoadState("networkidle");
    assert.equal(await page.getByRole("link", { name: /facture-[AB].txt/ }).count(), 0);
  } finally { await ctx.close(); }
});
