// Interface v2, défauts ponctuels (vague 0.5 du plan v3), contre le vrai serveur
// de labo : ⌘K depuis l'Accueil ouvre vraiment la discussion choisie (elle était
// sélectionnée, l'écran restait sur l'Accueil) ; plus de lueur indigo sur les
// interrupteurs des Réglages.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8967, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    const at = new Date(Date.now() - 3_600_000).toISOString();
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("df-1", "Facture Perrin à vérifier", "direct", at, at);
    db.prepare(`INSERT INTO messages (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run("df-1-u", "df-1", "user", "user", "Vous", 1, 0, "Vérifie la facture Perrin.", "done", "{}", at, null);
  } finally {
    db.close();
  }
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

let v2On = false;
async function open() {
  const opened = await harness.newPage();
  const { page } = opened;
  if (!v2On) {
    const r = await page.evaluate(async () => (await fetch("/api/settings/features", {
      method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
    })).json());
    assert.equal(r.ok, true, JSON.stringify(r));
    v2On = true;
    await page.reload({ waitUntil: "networkidle" });
  }
  await page.waitForSelector(".bclaude.bclaude--v2 .bclaude__top");
  return opened;
}

describe("interface v2 : défauts ponctuels", () => {
  it("⌘K depuis l'Accueil : la discussion choisie s'ouvre dans Discuter", async () => {
    const { ctx, page } = await open();
    try {
      await page.locator(".v2h").waitFor();
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "Palette de commandes" });
      await palette.waitFor();
      await page.keyboard.type("Facture Perrin");
      await palette.getByText("Facture Perrin à vérifier").first().click();
      await page.locator(".v2-umsg__bubble", { hasText: "Vérifie la facture Perrin." }).waitFor();
      assert.equal(await page.locator(".v2h").count(), 0, "l'Accueil a laissé la place à la discussion");
    } finally {
      await ctx.close();
    }
  });

  it("⌘K : une discussion abandonnée pendant son chargement ne ramène pas sur Discuter", async () => {
    const { ctx, page } = await open();
    try {
      await page.locator(".v2h").waitFor();
      let release;
      const held = new Promise((r) => { release = r; });
      await page.route((url) => url.pathname === "/api/conversations/df-1", async (route) => { await held; await route.continue(); });
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "Palette de commandes" });
      await palette.waitFor();
      await page.keyboard.type("Facture Perrin");
      await palette.getByText("Facture Perrin à vérifier").first().click();
      await page.keyboard.press("Escape");
      await palette.waitFor({ state: "detached" });
      await page.locator(".v2-foot__gear").click();
      await page.locator(".switch").first().waitFor();
      release();
      await page.waitForTimeout(800);
      assert.equal(await page.locator(".switch").count() > 0, true, "Réglages reste affiché");
      assert.equal(await page.locator(".v2-foot__gear").getAttribute("aria-current"), "page");
    } finally {
      await ctx.close();
    }
  });

  it("Réglages : un interrupteur allumé n'a plus de lueur indigo", async () => {
    const { ctx, page } = await open();
    try {
      await page.locator(".v2-foot__gear").click();
      const sw = page.locator(".switch").first();
      await sw.waitFor();
      if (!(await sw.getAttribute("class")).includes("switch--on")) await sw.click();
      const on = page.locator(".switch--on").first();
      await on.waitFor();
      assert.equal(await on.evaluate((el) => getComputedStyle(el).boxShadow), "none");
    } finally {
      await ctx.close();
    }
  });
});
