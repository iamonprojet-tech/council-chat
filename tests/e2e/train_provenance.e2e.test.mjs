import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => {
  harness = await startHarness({ port: 9531, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath);
  try {
    const date = new Date().toISOString();
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("proof", "Détails de réponse", "direct", date, date);
    const insert = db.prepare("INSERT INTO messages(id,conversation_id,role,author_id,author_name,content,status,meta,created_at) VALUES(?,?,?,?,?,?,?,?,?)");
    for (const [id, text, meta] of [
      ["old", "Réponse historique sans provenance", {}],
      ["known", "Réponse avec montants connus", { provenance: { chosenModel: "choisi", sentModel: "envoyé", returnedModel: "retourné", source: "fixture", measuredCostUsd: 5, providerEstimatedUsd: 2.5 } }],
      ["unknown", "Réponse avec coûts inconnus", { provenance: { sentModel: "envoyé" } }],
    ]) insert.run(id, "proof", "assistant", "claude", "Claude", text, "done", JSON.stringify(meta), date);
  } finally { db.close(); }
}, { timeout: 120_000 });
after(async () => { await harness?.close(); });
const post = (page, url, body) => page.evaluate(async ([url, body]) => {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`Réglage refusé : ${response.status}`);
}, [url, body]);
async function capture(page, name) {
  if (!process.env.BOBY_AUDIT_CAPTURES) return;
  mkdirSync(process.env.BOBY_AUDIT_CAPTURES, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height });
    if ((await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"))) !== (theme === "dark")) {
      await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
    }
    if (name === "expert-eur-taux" && await page.getByRole("dialog").count() === 0) await page.getByRole("button", { name: /2,00.*détail de conversion/ }).click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(process.env.BOBY_AUDIT_CAPTURES, `${name}-${theme}-${width}x${height}.png`), animations: "disabled" });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
test("provenance réservée à Expert, historique absent, montants convertis et inconnus conservés", async () => {
  let rates = true;
  const { ctx, page } = await harness.newPage({ beforeGoto: async p => {
    await p.route("**/api/fx/rates", r => r.fulfill({ json: rates ? { ok: true, source: "BCE", base: "EUR", date: "2026-10-14", last_known: false, rates: { USD: 1.25 } } : { ok: false } }));
  } });
  try {
    for (const [key, value] of [["ui.v2.enabled", true], ["ui.v3.enabled", true], ["ui.expert.enabled", false]]) await post(page, "/api/settings/features", { key, value });
    await post(page, "/api/settings/ui-prefs", { currency: "EUR" });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Détails de réponse", { exact: true }).click();
    await page.getByText("Réponse avec montants connus", { exact: true }).waitFor();
    const details = page.locator(".reply-provenance");
    await capture(page, "simple");
    assert.equal(await details.count(), 0, "aucun bloc technique dans le DOM en mode Simple");
    await page.getByRole("radio", { name: "Expert", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".reply-provenance").length === 2);
    assert.equal(await page.locator(".msg", { hasText: "Réponse historique sans provenance" }).locator(".reply-provenance").count(), 0);
    const known = page.locator(".msg", { hasText: "Réponse avec montants connus" }).locator(".reply-provenance");
    const unknown = page.locator(".msg", { hasText: "Réponse avec coûts inconnus" }).locator(".reply-provenance");
    await known.locator("summary").click(); await unknown.locator("summary").click();
    assert.match(await known.textContent(), /Coût facturé mesuré : 4,00.*€.*Estimation du logiciel fournisseur : 2,00.*€/s);
    assert.match(await unknown.textContent(), /Coût facturé mesuré : inconnu.*Estimation du logiciel fournisseur : inconnu/s);
    assert.doesNotMatch(await unknown.textContent(), /0,00|\$0/);
    await known.getByRole("button", { name: /2,00.*détail de conversion/ }).click();
    assert.match(await page.getByRole("dialog").textContent(), /montant d'origine 2,50.*\$.*taux BCE du 14 oct. 2026/s);
    await capture(page, "expert-eur-taux");
    await page.keyboard.press("Escape");
    await page.getByRole("radio", { name: "Simple", exact: true }).click();
    assert.equal(await details.count(), 0);
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Détails de réponse", { exact: true }).click();
    assert.equal(await details.count(), 0, "Simple est conservé après rechargement");
    await page.route("**/api/settings/features", r => r.fulfill({ status: 500, json: { ok: false } }));
    await page.getByRole("radio", { name: "Expert", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent === "Simple");
    assert.equal(await details.count(), 0, "refus d'Expert : la provenance revient aussi au mode Simple");
    await page.unroute("**/api/settings/features");
    rates = false;
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Détails de réponse", { exact: true }).click();
    await page.getByRole("radio", { name: "Expert", exact: true }).click();
    await known.locator("summary").click();
    assert.match(await known.textContent(), /2,50.*\$.*taux indisponible/s);
    await capture(page, "expert-sans-taux");
  } finally { await ctx.close(); }
});
