// Interface v2, Relancer et Corriger la demande, contre le vrai serveur de labo
// (fournisseur simulé, aucune clé) : la variante est coupée AVANT la demande
// (option serveur `before`), Relancer renvoie la même demande, Corriger la pose
// dans la zone sans rien envoyer, « Relancer avec… » choisit une autre IA.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ v3: false, port: 8963, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

/** Discussion neuve : une demande et la réponse de Claude, la plus récente de la liste. */
function seed(id) {
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    const now = Date.now();
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
      .run(id, `Délai de pose ${id}`, "direct", new Date(now - 60_000).toISOString(), new Date(now).toISOString());
    const msg = db.prepare(`INSERT INTO messages
      (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    msg.run(`${id}-u`, id, "user", "user", "Vous", 1, 0, "Quel délai pour la pose ?", "done", "{}", new Date(now - 50_000).toISOString(), null);
    msg.run(`${id}-a`, id, "assistant", "claude", "Claude", 1, 1, "Ancienne réponse : trois semaines.", "done", "{}", new Date(now - 40_000).toISOString(), null);
  } finally {
    db.close();
  }
}

let v2On = false;
async function open(id, commands) {
  seed(id);
  const opened = await harness.newPage({
    beforeGoto: (p) => p.on("websocket", (socket) => socket.on("framesent", (frame) => commands.push(JSON.parse(String(frame.payload))))),
  });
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
  await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
  await page.getByText("Ancienne réponse : trois semaines.").waitFor();
  return opened;
}

const sends = (commands) => commands.filter((c) => c.type === "send");
const bar = (page) => page.getByRole("group", { name: "Actions sur la réponse de Claude" });
const messagesOf = (page, id) => page.evaluate(async (c) => (await (await fetch(`/api/conversations/${c}`, { credentials: "same-origin" })).json()).messages, id);

describe("interface v2 : relancer et corriger la demande", () => {
  it("Relancer : variante coupée avant la demande, même demande renvoyée, nouvelle réponse", async () => {
    const commands = [];
    const { ctx, page } = await open("rl-1", commands);
    try {
      // Un double clic ne lance qu'une relance (une variante, un tour facturé).
      await bar(page).getByRole("button", { name: "Relancer", exact: true }).dblclick();
      await page.getByText("Réponse locale du fournisseur simulé.").waitFor();
      await page.waitForTimeout(1_000);
      assert.equal(sends(commands).length, 1);
      assert.equal((await page.evaluate(async () => (await (await fetch("/api/conversations", { credentials: "same-origin" })).json()).conversations))
        .filter((c) => c.title === "Délai de pose rl-1 — variante").length, 1);
      const sent = sends(commands)[0];
      assert.equal(sent.text, "Quel délai pour la pose ?");
      assert.notEqual(sent.conversationId, "rl-1", "dans la variante, pas dans l'original");
      const variant = await messagesOf(page, sent.conversationId);
      assert.deepEqual(variant.map((m) => m.content), ["Quel délai pour la pose ?", "Réponse locale du fournisseur simulé."]);
      assert.equal(await page.getByText("Ancienne réponse : trois semaines.").count(), 0);
      assert.equal((await messagesOf(page, "rl-1")).length, 2, "l'original est intact");
    } finally {
      await ctx.close();
    }
  });

  it("Corriger la demande : texte pré-rempli, rien d'envoyé ; Relancer avec… une autre IA", async () => {
    const commands = [];
    const { ctx, page } = await open("rl-2", commands);
    try {
      await bar(page).getByRole("button", { name: "Corriger la demande" }).click();
      await page.getByRole("heading", { name: "Que voulez-vous faire ?", level: 1 }).waitFor();
      const box = page.getByRole("textbox", { name: "Message au conseil" });
      await page.waitForFunction(() => document.querySelector("textarea.composer__input")?.value === "Quel délai pour la pose ?");
      assert.equal(await box.evaluate((el) => el === document.activeElement), true, "le curseur est dans la zone");
      assert.equal(sends(commands).length, 0);

      // Retour à l'original, « Relancer avec… » : menu au clavier, Échap rend le focus.
      await page.locator(".bclaude__conv", { hasText: "Délai de pose rl-2" }).filter({ hasNotText: "variante" }).first().click();
      await page.getByText("Ancienne réponse : trois semaines.").waitFor();
      const more = bar(page).getByRole("button", { name: "Relancer avec…" });
      await more.click();
      const menu = page.getByRole("menu", { name: "Relancer avec" });
      await menu.waitFor();
      assert.equal(await menu.getByRole("menuitem").first().evaluate((el) => el === document.activeElement), true);
      // Chaque choix dit ce qu'il coûtera, avant d'être pris.
      assert.match(await menu.getByRole("menuitem").first().textContent(), /^Claude seul\s+(moins de 0,01|environ \d+,\d+)\s\$$/u);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      assert.equal(await more.evaluate((el) => el === document.activeElement), true);
      assert.equal(sends(commands).length, 0);
      // Tab quitte le menu : il se ferme, il ne reste pas ouvert derrière le focus.
      await more.click();
      await menu.waitFor();
      await page.keyboard.press("Tab");
      await menu.waitFor({ state: "detached" });
      await more.click();
      await menu.getByRole("menuitem", { name: /^Claude seul/ }).click();
      await page.getByText("Réponse locale du fournisseur simulé.").waitFor();
      const sent = sends(commands)[0];
      assert.deepEqual([sent.mode, sent.participantIds, sent.text], ["direct", ["claude"], "Quel délai pour la pose ?"]);
    } finally {
      await ctx.close();
    }
  });

  it("pendant qu'une relance prépare sa variante, un envoi de la zone de saisie ne part pas", async () => {
    const commands = [];
    const { ctx, page } = await open("rl-6", commands);
    try {
      // La création de la variante prend du temps : on écrit et on envoie pendant ce temps.
      await page.route("**/fork", async (route) => { await new Promise((r) => setTimeout(r, 1_500)); await route.fallback(); });
      await bar(page).getByRole("button", { name: "Relancer", exact: true }).click();
      const box = page.getByRole("textbox", { name: "Message au conseil" });
      await box.fill("Autre question");
      await box.press("Enter");
      await page.getByText("Une relance se prépare : attendez qu'elle s'ouvre.").first().waitFor();
      await page.getByText("Réponse locale du fournisseur simulé.").waitFor();
      assert.deepEqual(sends(commands).map((c) => c.text), ["Quel délai pour la pose ?"]);
    } finally {
      await ctx.close();
    }
  });

  it("une autre discussion ouverte, ou une variante illisible, pendant la préparation : rien n'est envoyé", async () => {
    const commands = [];
    seed("rl-7b");
    const { ctx, page } = await open("rl-7", commands);
    try {
      await page.route("**/fork", async (route) => { await new Promise((r) => setTimeout(r, 1_500)); await route.fallback(); });
      await bar(page).getByRole("button", { name: "Relancer", exact: true }).click();
      await page.locator(".bclaude__conv", { hasText: "Délai de pose rl-7b" }).first().click();
      await page.waitForTimeout(3_000);
      assert.equal(sends(commands).length, 0, "la relance abandonnée n'envoie rien");
      await page.unroute("**/fork");
      // La variante ne se charge pas (429) : ni ouverte, ni envoi.
      await page.locator(".bclaude__conv", { hasText: "Délai de pose rl-7" }).filter({ hasNotText: "rl-7b" }).filter({ hasNotText: "variante" }).first().click();
      await page.getByText("Ancienne réponse : trois semaines.").first().waitFor();
      await page.route(/\/api\/conversations\/[^/]+$/, (route) => (route.request().method() === "GET" && !/rl-7$/.test(route.request().url())
        ? route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ statusCode: 429, error: "Too Many Requests" }) })
        : route.fallback()));
      await bar(page).getByRole("button", { name: "Relancer", exact: true }).click();
      await page.getByText("Impossible de charger la conversation.").first().waitFor();
      await page.waitForTimeout(1_000);
      assert.equal(sends(commands).length, 0);
    } finally {
      await ctx.close();
    }
  });

  it("pendant un tour, ni Relancer ni Corriger n'ouvrent de variante", async () => {
    const commands = [];
    const { ctx, page } = await open("rl-4", commands);
    try {
      let forks = 0;
      page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/fork")) forks += 1; });
      const box = page.getByRole("textbox", { name: "Message au conseil" });
      await box.fill("E2E_STOP_PROBE suite");
      await box.press("Enter");
      await page.getByText("Génération simulée en cours.").waitFor();
      const first = page.locator(".v2-turn").first();
      await first.hover();
      await first.getByRole("button", { name: "Corriger la demande" }).click();
      await page.getByText("Un tour est en cours : attendez sa fin ou arrêtez-le.").first().waitFor();
      assert.equal(forks, 0);
      await page.getByRole("button", { name: "Arrêter", exact: true }).click();
    } finally {
      await ctx.close();
    }
  });

  it("clavier : Tab jusqu'à Arrêter, Échap arrête, la zone de saisie revient", async () => {
    const commands = [];
    const { ctx, page } = await open("rl-5", commands);
    try {
      await page.locator(".v2-side").getByRole("button", { name: "Nouvelle demande" }).click();
      const box = page.getByRole("textbox", { name: "Message au conseil" });
      await box.focus();
      await page.keyboard.type("E2E_STOP_PROBE au clavier");
      await page.keyboard.press("Enter");
      await page.getByText("Génération simulée en cours.").waitFor();
      const stop = page.getByRole("button", { name: "Arrêter", exact: true });
      for (let i = 0; i < 8 && !(await stop.evaluate((el) => el === document.activeElement)); i += 1) await page.keyboard.press("Tab");
      assert.equal(await stop.evaluate((el) => el === document.activeElement), true, "Arrêter atteint au clavier");
      // Le labo plafonne les requêtes : une liste des IA refusée (429) à la fin du tour ne fait pas planter l'écran.
      await page.route("**/api/connectors", (r) => r.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ statusCode: 429, error: "Too Many Requests" }) }));
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Envoyer", exact: true }).waitFor();
      assert.equal(commands.filter((c) => c.type === "stop").length, 1);
      await page.waitForTimeout(1_000);
      assert.equal(await page.getByText("Erreur d'affichage", { exact: false }).count(), 0);
      await page.getByText("Génération simulée en cours.").waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("sans IA choisie, Relancer prévient et ne crée rien", async () => {
    const commands = [];
    const { ctx, page } = await open("rl-3", commands);
    try {
      let forks = 0;
      page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/fork")) forks += 1; });
      await page.getByRole("button", { name: /^Réglages avancés/ }).click();
      await page.getByRole("group", { name: "IA participantes" }).getByRole("button", { name: /^@Claude/ }).click();
      await page.keyboard.press("Escape");
      await bar(page).getByRole("button", { name: "Relancer", exact: true }).click();
      await page.getByText("Choisissez au moins une IA avant de relancer.").waitFor();
      assert.equal(forks, 0);
      assert.equal(sends(commands).length, 0);
      await page.getByRole("button", { name: "Envoyer", exact: true }).waitFor();
    } finally {
      await ctx.close();
    }
  });
});
