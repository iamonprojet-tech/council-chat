// « Ajouter une IA » (Réglages et sélecteur d'IA du composer) : liste avec états réels, commande de
// connexion à copier, clé collée (chiffrée, jamais réaffichée), test réel et résultat en clair.
// Captures : AJOUTER_IA_CAPTURES=<dossier> (clair/sombre, 1440 et 390 px).
import { strict as assert } from "node:assert";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
before(async () => {
  harness = await startHarness({ port: 8953, fixtureConnector: true });
  // Une seule fois : chaque écriture de réglage compte dans la limite de requêtes par minute.
  const { ctx, page } = await harness.newPage();
  try { for (const k of ["ui.v2.enabled", "ui.v3.enabled"]) { const r = await setFeature(page, k, true); assert.equal(r.ok, true, JSON.stringify(r)); } } finally { await ctx.close(); }
}, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

const OUT = process.env.AJOUTER_IA_CAPTURES;
const setFeature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);

async function openV3(page, dark = false) {
  await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
  if (dark) await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
}
const shot = async (page, name) => { if (OUT) { await page.waitForTimeout(350); /* fin du fondu du dialogue */ mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: join(OUT, `${name}.png`) }); } };
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

async function openDialog(page) {
  const menu = page.getByRole("button", { name: "Ouvrir le menu" });
  if (await menu.isVisible()) await menu.click(); // 390 px : le menu latéral est replié
  await page.getByRole("button", { name: /^Réglages/ }).first().click();
  await page.getByRole("button", { name: "Ajouter une IA" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Ajouter une IA" });
  await dialog.waitFor();
  return dialog;
}

describe("Ajouter une IA", () => {
  for (const [label, width, height, dark] of [["clair-1440", 1440, 900, false], ["sombre-1440", 1440, 900, true], ["clair-390", 390, 844, false], ["sombre-390", 390, 844, true]]) {
    it(`liste des IA et parcours Gemini (Antigravity), clé DeepSeek — ${label}`, async () => {
      const { ctx, page } = await harness.newPage({ width, height });
      const errors = [];
      const apiBodies = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("response", async (r) => { if (r.url().includes("/api/ia/")) apiBodies.push(await r.text().catch(() => "")); });
      try {
        await openV3(page, dark);
        const dialog = await openDialog(page);
        // Les huit IA prises en charge, avec leur état dit en clair.
        for (const name of ["Claude", "Codex", "Gemini (Antigravity)", "OpenCode", "Grok", "Kimi", "DeepSeek", "GLM"]) {
          await dialog.getByRole("listitem").filter({ hasText: name }).first().waitFor();
        }
        assert.equal(await dialog.getByRole("listitem").count(), 8);
        const listText = await dialog.innerText();
        for (const technique of ["inference_tested", "failed", "needsLogin"]) assert.ok(!listText.includes(technique), technique);
        await shot(page, `${label}-1-liste`);

        // IA par compte : la commande exacte, copiable, puis un test réel dont le résultat s'écrit en clair.
        await dialog.getByRole("button", { name: "Ajouter Gemini (Antigravity)" }).click();
        await dialog.getByText("agy", { exact: true }).waitFor();
        await dialog.getByRole("button", { name: "Copier la commande agy" }).waitFor();
        await dialog.getByRole("button", { name: "J'ai terminé, tester" }).click();
        const result = dialog.getByRole("status");
        await result.waitFor({ timeout: 45_000 });
        assert.match(await result.innerText(), /^Gemini \(Antigravity\) : (Non connectée|Indisponible|Ne répond pas|Répond)/);
        await shot(page, `${label}-2-connexion-resultat`);
        await dialog.getByRole("button", { name: "Retour" }).click();

        // IA par clé : champ masqué, clé enregistrée chiffrée, résultat en clair, clé jamais réaffichée.
        const KEY = ["sk", "e2e", "0123456789abcdefghij"].join("-"); // pas de littéral : le détecteur de secrets le prendrait pour une vraie clé
        await dialog.getByRole("button", { name: "Ajouter DeepSeek" }).click();
        const field = dialog.getByLabel("Coller la clé API de DeepSeek");
        assert.equal(await field.getAttribute("type"), "password");
        await field.fill("trop court");
        await dialog.getByRole("button", { name: "Enregistrer et tester" }).click();
        await dialog.getByRole("alert").waitFor();
        assert.match(await dialog.getByRole("alert").innerText(), /bonne forme/);
        await field.fill(KEY);
        await dialog.getByRole("button", { name: "Enregistrer et tester" }).click();
        await dialog.getByRole("status").waitFor({ timeout: 60_000 });
        assert.match(await dialog.getByRole("status").innerText(), /^DeepSeek : (Répond|Ne répond pas|Non connectée|Indisponible)/);
        assert.equal(await field.inputValue(), "", "le champ est vidé après l'enregistrement");
        assert.ok(!(await page.content()).includes(KEY), "la clé n'est jamais dans la page");
        assert.ok(apiBodies.every((b) => !b.includes(KEY)), "ni dans une réponse du serveur");
        await dialog.getByText("Une clé est déjà enregistrée").waitFor();
        await shot(page, `${label}-3-cle-resultat`);
        await dialog.getByRole("button", { name: "Retirer la clé" }).click();
        await page.getByRole("dialog", { name: "Retirer la clé de DeepSeek ?", exact: true }).getByRole("button", { name: "Retirer la clé", exact: true }).click();
        await page.getByRole("dialog", { name: "Retirer la clé de DeepSeek ?", exact: true }).waitFor({ state: "hidden" });
        await dialog.getByText("Une clé est déjà enregistrée").waitFor({ state: "detached" });
        assert.equal(await noOverflow(page), true, "aucun débordement horizontal");
        assert.deepEqual(errors, []);
      } finally { await ctx.close(); }
    });
  }

  it("depuis le sélecteur d'IA du composer, « Ajouter une IA » ouvre la même boîte dans Réglages", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await openV3(page);
      await page.keyboard.press("ControlOrMeta+Shift+Enter");
      await page.locator(".bclaude__dock .v2-route").waitFor();
      await page.waitForLoadState("networkidle");
      const picker = page.getByRole("dialog", { name: "Choisir les IA" });
      // Le composer se réhydrate juste après ⌘N et peut refermer un panneau ouvert trop tôt : on rouvre tant qu'il n'est pas stable.
      await assert.doesNotReject(async () => {
        for (let i = 0; i < 5; i++) {
          await page.keyboard.press("ControlOrMeta+Shift+M");
          await picker.waitFor({ timeout: 3_000 });
          await page.waitForTimeout(500);
          if (await picker.isVisible()) return;
        }
        throw new Error("le sélecteur d'IA ne reste pas ouvert");
      });
      await picker.getByRole("button", { name: "Ajouter une IA" }).click();
      await page.getByRole("dialog", { name: "Ajouter une IA" }).waitFor();
      await page.locator("h1.view-title", { hasText: "Réglages" }).waitFor(); // hors du dialogue : masqué aux lecteurs d'écran, donc pas par rôle
      await shot(page, "composer-vers-ajouter");
    } finally { await ctx.close(); }
  });
});
