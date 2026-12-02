// Vrai catalogue du labo, aucun compte ni installation : seulement ouverture et abandon.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;
const uiBuildCache = {};
beforeEach(async () => { harness = await startHarness({ port: 9106, uiBuildCache }); }, { timeout: 120_000 });
afterEach(async () => { await harness?.close(); });

async function catalogue(width = 1440, height = 900, theme = "light") {
  const opened = await harness.newPage({ width, height, beforeGoto: async (page) => {
    await page.addInitScript((theme) => localStorage.setItem("boby.claudeTheme", theme), theme);
    // Le vrai catalogue n'offre plus de fiche à clé (aucun service à clé ne se branche depuis l'écran, #385) :
    // on rend E2B Sandbox branchable, le reste de la réponse est celle du vrai serveur.
    await page.route("**/api/connectors/marketplace", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.marketplace = body.marketplace.map((entry) => entry.id === "e2b_sandbox"
        ? { ...entry, connectable: true, install_unavailable: false, status: "not_installed" } : entry);
      await route.fulfill({ response, json: body });
    });
  } });
  const { page } = opened;
  page.setDefaultTimeout(20_000);
  for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) {
    assert.equal(await page.evaluate(async (key) => (await (await fetch("/api/settings/features", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }),
    })).json()).ok, key), true);
  }
  await page.reload({ waitUntil: "networkidle" });
  if (width < 900) await page.getByRole("button", { name: "Ouvrir le menu" }).click();
  await page.getByRole("button", { name: "Bibliothèque", exact: true }).click();
  await page.waitForTimeout(400);
  await goTo(page, "Catalogue");
  await page.getByRole("searchbox", { name: "Rechercher un connecteur" }).fill("E2B Sandbox");
  return opened;
}

test("captures du détail ouvert au bureau et au téléphone, clair et sombre", async () => {
  const directory = process.env.AUDIT_L02_CAPTURES;
  if (directory) mkdirSync(directory, { recursive: true });
  for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
    const { page, ctx } = await catalogue(width, height, theme);
    try {
      await page.getByRole("heading", { name: "E2B Sandbox", exact: true }).click();
      await page.getByRole("button", { name: "Annuler", exact: true }).waitFor();
      await page.waitForTimeout(400);
      if (directory) await page.screenshot({ animations: "disabled", path: join(directory, `e2b-${width}x${height}-${theme}.png`) });
      assert.equal(await page.locator('input[type="password"]').count(), 1);
    } finally { await ctx.close(); }
  }
});

test("Tab et Entrée ouvrent la même fiche ; Échap ferme et rend le focus", async () => {
  const { page, ctx } = await catalogue();
  try {
    const card = page.getByRole("button", { name: "Ouvrir E2B Sandbox", exact: true });
    assert.equal(await card.count(), 1);
    await page.getByRole("searchbox", { name: "Rechercher un connecteur" }).focus();
    for (let i = 0; i < 15 && !(await card.evaluate((node) => node === document.activeElement)); i++) await page.keyboard.press("Tab");
    assert.equal(await card.evaluate((node) => node === document.activeElement), true);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "E2B Sandbox", exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute("aria-modal"), "true");
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press("Tab");
      assert.equal(await dialog.evaluate((node) => node.contains(document.activeElement)), true);
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Ouvrir E2B Sandbox");
    assert.equal(await card.evaluate((node) => node === document.activeElement), true);
    await card.click();
    await dialog.waitFor();
    await page.keyboard.press("Escape");
  } finally { await ctx.close(); }
});

test("Annuler, fermer et changer de service effacent les valeurs sans envoi", async () => {
  const { page, ctx } = await catalogue();
  let posts = 0;
  page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/marketplace/install/")) posts++; });
  try {
    for (const close of ["Annuler", "Fermer", "Escape"]) {
      await page.getByRole("heading", { name: "E2B Sandbox", exact: true }).click();
      const field = page.locator('input[type="password"]');
      await field.fill("valeur-factice-abandonnee");
      if (close === "Escape") await page.keyboard.press("Escape");
      else await page.getByRole("button", { name: close, exact: true }).click();
      await page.getByRole("heading", { name: "E2B Sandbox", exact: true }).click();
      assert.equal(await field.inputValue(), "");
      await field.fill("autre-valeur-factice");
      await page.getByRole("button", { name: "Annuler", exact: true }).click();
      await page.getByRole("searchbox", { name: "Rechercher un connecteur" }).fill("Notion");
      assert.equal(await page.getByRole("button", { name: "Ouvrir Notion", exact: true }).count(), 0, "le service indisponible n'a pas de fiche");
      assert.equal(await field.count(), 0, "le service indisponible ne reçoit aucun champ ni valeur");
      await page.getByRole("searchbox", { name: "Rechercher un connecteur" }).fill("E2B Sandbox");
      await page.getByRole("heading", { name: "E2B Sandbox", exact: true }).click();
      assert.equal(await field.inputValue(), "", "le retour au service disponible ne restaure pas la valeur");
      await page.getByRole("button", { name: "Annuler", exact: true }).click();
    }
    assert.equal(posts, 0);
  } finally { await ctx.close(); }
});
