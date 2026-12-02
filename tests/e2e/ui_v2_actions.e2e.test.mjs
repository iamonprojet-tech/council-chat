// Interface v2, barre d'actions des réponses, cas particuliers du conseil, contre
// le vrai serveur de labo : réponse hors tour (round 0) après un conseil, débat
// arrêté avant le juge. Fichier à part : le labo plafonne les requêtes par session.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ v3: false, port: 8977, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

async function api(page, method, url, body) {
  return page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, {
      method: m,
      credentials: "same-origin",
      headers: b ? { "content-type": "application/json" } : {},
      body: b ? JSON.stringify(b) : undefined,
    });
    return r.json();
  }, [method, url, body]);
}

const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();

let v2On = false;
async function openV2(opts = {}) {
  const opened = await harness.newPage(opts);
  if (!v2On) {
    const r = await api(opened.page, "POST", "/api/settings/features", { key: "ui.v2.enabled", value: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    v2On = true;
    await opened.page.reload({ waitUntil: "networkidle" });
  }
  await opened.page.waitForSelector(".bclaude.bclaude--v2 .bclaude__top");
  // L'accueil (tableau de bord) est l'écran d'arrivée en v2 : on passe sur Discuter,
  // où la dernière discussion est restée ouverte.
  const menu = opened.page.getByRole("button", { name: "Ouvrir le menu" });
  if (await menu.isVisible()) await menu.click();
  await opened.page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
  return opened;
}

describe("interface v2 : barre d'actions, cas du conseil", () => {
  it("conseil suivi d'une réponse hors tour (round 0) : elle a aussi sa barre d'actions", async () => {
    const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
    try {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("d1-suite", "Conseil puis refus", "debate", at(500_000), new Date().toISOString());
      const msg = db.prepare(`INSERT INTO messages
        (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      msg.run("s-u", "d1-suite", "user", "user", "Vous", 1, 0, "Quel bois ?", "done", "{}", at(490_000), null);
      msg.run("s-1", "d1-suite", "assistant", "claude", "Claude", 1, 1, "Du chêne.", "done", "{}", at(480_000), null);
      msg.run("s-j", "d1-suite", "judge", "claude", "Claude (juge)", 1, 3, "Synthèse : du chêne.", "done", "{}", at(470_000), null);
      msg.run("s-0", "d1-suite", "assistant", "safety", "Safety (ASI01)", 1, 0, "Demande refusée.", "done", "{}", at(460_000), null);
    } finally {
      db.close();
    }
    const { ctx, page } = await openV2();
    try {
      await page.getByText("Demande refusée.").waitFor();
      const bars = page.locator(".v2-actions[role=group]");
      assert.deepEqual(await bars.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))),
        ["Actions sur la réponse de Claude (juge)", "Actions sur la réponse de Safety (ASI01)"]);
      await bars.nth(1).getByRole("button", { name: "Copier" }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("débat arrêté avant le juge : la barre suit l'avis affiché, « Copié » ne passe pas à l'avis suivant", async () => {
    const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
    try {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("d1-sansjuge", "Débat interrompu", "debate", at(400_000), new Date().toISOString());
      const msg = db.prepare(`INSERT INTO messages
        (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      msg.run("n-u", "d1-sansjuge", "user", "user", "Vous", 1, 0, "Quel vernis ?", "done", "{}", at(390_000), null);
      msg.run("n-1", "d1-sansjuge", "assistant", "claude", "Claude", 1, 1, "Un vernis mat.", "done", "{}", at(380_000), null);
      msg.run("n-2", "d1-sansjuge", "assistant", "gemini", "Gemini", 1, 1, "Une huile dure.", "done", "{}", at(379_000), null);
      msg.run("n-n", "d1-sansjuge", "assistant", "council", "Council", 1, 1, "Consensus du council — Désaccord (1/2)", "done", "{}", at(378_000), null);
    } finally {
      db.close();
    }
    const { ctx, page } = await openV2();
    try {
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
      const tabs = page.getByRole("tablist", { name: "Avis par IA" }).getByRole("tab");
      await tabs.nth(0).click();
      await page.getByRole("group", { name: "Actions sur la réponse de Claude" }).getByRole("button", { name: "Copier" }).click();
      await page.getByRole("button", { name: "Copié" }).waitFor();
      await tabs.nth(1).click();
      const bar = page.getByRole("group", { name: "Actions sur la réponse de Gemini" });
      await bar.waitFor();
      assert.equal(await bar.getByRole("button", { name: "Copié" }).count(), 0);
      await bar.getByRole("button", { name: "Copier" }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("réponse interrompue : Copier et Repartir d'ici restent ; une copie refusée le dit", async () => {
    const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
    try {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("d1-echec", "Réponse en échec", "direct", at(300_000), new Date().toISOString());
      const msg = db.prepare(`INSERT INTO messages
        (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      msg.run("e-u", "d1-echec", "user", "user", "Vous", 1, 0, "Calcule la TVA.", "done", "{}", at(290_000), null);
      // Un échec a sa carte (carte d'erreur) ; une réponse interrompue par vous garde la barre.
      msg.run("e-a", "d1-echec", "assistant", "claude", "Claude", 1, 1, "Début de calcul.", "error", JSON.stringify({ user_aborted: true }), at(280_000), null);
    } finally {
      db.close();
    }
    const { ctx, page } = await openV2();
    try {
      const bar = page.getByRole("group", { name: "Actions sur la réponse de Claude" });
      await bar.getByRole("button", { name: "Repartir d’ici" }).waitFor();
      // Presse-papiers refusé (permission, contexte non sécurisé).
      await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("refusé")); });
      await bar.getByRole("button", { name: "Copier" }).click();
      await bar.getByRole("button", { name: "Copie impossible" }).waitFor();
      await bar.getByRole("button", { name: "Copier" }).waitFor({ timeout: 4_000 });
    } finally {
      await ctx.close();
    }
  });

});
