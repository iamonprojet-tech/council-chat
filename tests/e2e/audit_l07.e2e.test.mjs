import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 8967, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });
const fulfill = (r, body, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const capture = async (page, name) => {
  if (!process.env.L07_CAPTURES) return;
  mkdirSync(process.env.L07_CAPTURES, { recursive: true });
  await page.waitForTimeout(350); // Attendre la fin du fondu des dialogues.
  await page.screenshot({ path: join(process.env.L07_CAPTURES, `${name}.png`) });
};

for (const [label, width, height, theme] of [["clair-1440", 1440, 900, "light"], ["sombre-1440", 1440, 900, "dark"], ["clair-390", 390, 844, "light"], ["sombre-390", 390, 844, "dark"]]) {
  test(`L07 : chemin Codex unique, serveur distinct, retrait confirmé — ${label}`, async () => {
    const keyOnServer = width === 390;
    let stored = true;
    let deletes = 0;
    let mode = "http-error";
    let connection = { ok: true, phase: "idle", account: null, model: "modèle de test", effort: "high" };
    const { ctx, page } = await harness.newPage({ width, height, beforeGoto: async (page) => {
      await page.route("**/api/ia/catalog", (r) => fulfill(r, { ias: [
        { id: "codex", method: "login", loginCommand: "codex login" },
        { id: "claude", method: "login", loginCommand: "claude auth login" },
        { id: "deepseek_api", method: "key", keyStored: stored, keyOnServer },
      ] }));
      await page.route("**/api/ia/deepseek_api/key", (r) => {
        assert.equal(r.request().method(), "DELETE"); deletes++;
        if (mode === "http-error") return fulfill(r, { error: "Coffre indisponible" }, 500);
        if (mode === "malformed") return fulfill(r, { ok: "true" });
        if (mode === "refused") return fulfill(r, { ok: false, error: "Retrait refusé" });
        stored = false; return fulfill(r, { ok: true });
      });
      await page.route("**/api/connectors/codex/connection", (r) => width === 390 ? fulfill(r, connection) : fulfill(r, { ok: false, error: "Connexion indisponible au laboratoire" }, 503));
      await page.route("**/api/connectors/codex/connection/start", (r) => {
        connection = { ...connection, phase: "pending", userCode: "TEST-1234", verificationUrl: "https://example.test/device" };
        return fulfill(r, connection);
      });
    } });
    try {
      await page.evaluate(() => { document.documentElement.classList.add("v3"); });
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      const menu = page.getByRole("button", { name: "Ouvrir le menu" });
      if (await menu.isVisible()) await menu.click();
      await page.getByRole("button", { name: /^Réglages/ }).first().click();
      await page.getByRole("button", { name: "Ajouter une IA" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Ajouter une IA" });
      await dialog.getByRole("button", { name: /(?:Ajouter|Reconfigurer) Codex/ }).click();
      await dialog.waitFor({ state: "hidden", timeout: 3_000 });
      await page.waitForFunction(() => document.activeElement?.id === "codex-connection");
      const card = page.getByRole("region", { name: "Mes IA" });
      assert.match(await card.innerText(), /Mac est distincte/);
      const connect = card.getByRole("button", { name: "Connecter Codex", exact: true });
      if (width === 390) {
        await connect.click();
        await card.getByText("TEST-1234", { exact: true }).waitFor();
        await card.getByRole("link", { name: "Ouvrir ChatGPT pour connecter" }).scrollIntoViewIfNeeded();
      } else assert.equal(await connect.isDisabled(), true);
      assert.equal(await page.getByText("codex login", { exact: true }).count(), 0);
      await capture(page, `${label}-codex`);
      await page.getByRole("button", { name: "Ajouter une IA" }).first().click();
      await dialog.getByRole("button", { name: /(?:Ajouter|Reconfigurer) Claude/ }).click();
      assert.match(await dialog.innerText(), /Mac.*ne connecte pas.*serveur/s);
      await capture(page, `${label}-serveur`);
      await dialog.getByRole("button", { name: "Retour" }).click();
      await dialog.getByRole("button", { name: /(?:Ajouter|Reconfigurer) DeepSeek/ }).click();
      await dialog.getByRole("button", { name: "Retirer la clé", exact: true }).click();
      const confirmation = page.getByRole("dialog", { name: "Retirer la clé de DeepSeek ?", exact: true });
      await confirmation.waitFor();
      assert.equal(deletes, 0);
      assert.match(await confirmation.innerText(), keyOnServer ? /serveur.*reste utilisée/s : /ne pourra plus répondre.*fournisseur reste valide/s);
      await capture(page, `${label}-confirmation`);
      await confirmation.getByRole("button", { name: "Annuler", exact: true }).click();
      assert.equal(deletes, 0);
      await dialog.getByRole("button", { name: "Retirer la clé", exact: true }).click();
      await confirmation.getByRole("button", { name: "Retirer la clé", exact: true }).click();
      await confirmation.getByRole("alert").waitFor();
      assert.equal(deletes, 1); assert.equal(stored, true);
      assert.match(await confirmation.getByRole("alert").innerText(), /Coffre indisponible/);
      mode = "refused";
      await confirmation.getByRole("button", { name: "Retirer la clé", exact: true }).click();
      await confirmation.getByText("Retrait refusé", { exact: true }).waitFor();
      assert.equal(deletes, 2); assert.equal(stored, true);
      mode = "malformed";
      await confirmation.getByRole("button", { name: "Retirer la clé", exact: true }).click();
      await confirmation.getByText("La clé n'a pas été retirée.", { exact: true }).waitFor();
      assert.equal(deletes, 3); assert.equal(stored, true);
      mode = "success";
      await confirmation.getByRole("button", { name: "Retirer la clé", exact: true }).click();
      await confirmation.waitFor({ state: "hidden" });
      assert.equal(deletes, 4); assert.equal(stored, false);
      assert.match(await dialog.getByRole("status").innerText(), /Clé enregistrée retirée/);
      assert.equal(await dialog.getByRole("button", { name: "Retirer la clé", exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    } finally { await ctx.close(); }
  });
}


test("L07 : le sélecteur du composer renvoie aussi à la carte Codex unique", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) {
      await page.evaluate(async (key) => {
        const r = await fetch("/api/settings/features", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }) });
        if (!r.ok) throw new Error("Activation UI impossible");
      }, key);
    }
    await page.reload();
    await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await page.locator(".bclaude__dock .v2-route").waitFor();
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("ControlOrMeta+Shift+M");
    await page.getByRole("dialog", { name: "Choisir les IA" }).getByRole("button", { name: "Ajouter une IA" }).click();
    await page.getByRole("dialog", { name: "Ajouter une IA" }).getByRole("button", { name: /(?:Ajouter|Reconfigurer) Codex/ }).click();
    await page.waitForFunction(() => document.activeElement?.id === "codex-connection");
    assert.equal(await page.getByRole("dialog", { name: "Ajouter une IA" }).count(), 0);
    assert.equal(await page.getByRole("region", { name: "Mes IA" }).count(), 1);
  } finally { await ctx.close(); }
});
