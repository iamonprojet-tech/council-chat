// Interface v2, réponses en erreur dans Discuter, contre le vrai serveur de labo
// (fournisseur simulé, aucune clé) : une erreur ne ressemble plus à une réponse
// (carte distincte, cause en une phrase, détail replié) et propose « Relancer »
// et « Demander à une autre IA », qui marchent ; une réponse interrompue par
// vous reste une réponse.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ v3: false, port: 8965, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

function seed(id, replies, status = "error") {
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    const now = Date.now();
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
      .run(id, `Calcul de TVA ${id}`, "direct", new Date(now - 60_000).toISOString(), new Date(now).toISOString());
    const msg = db.prepare(`INSERT INTO messages
      (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    msg.run(`${id}-u`, id, "user", "user", "Vous", 1, 0, "Calcule la TVA sur 4 260 € HT.", "done", "{}", new Date(now - 50_000).toISOString(), null);
    replies.forEach(([content, meta], i) => msg.run(`${id}-a${i}`, id, "assistant", "claude", "Claude", 1, 1, content, status, JSON.stringify(meta), new Date(now - 40_000 + i).toISOString(), null));
  } finally {
    db.close();
  }
}

let v2On = false;
async function open(commands) {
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
  return opened;
}

const sends = (commands) => commands.filter((c) => c.type === "send");

describe("interface v2 : réponses en erreur", () => {
  it("carte d'erreur distincte, détail replié ; Relancer et Demander à une autre IA marchent", async () => {
    seed("er-1", [["⚠️ Claude a renvoyé une erreur. Réessayez. Détail technique : spawn EACCES", {}]]);
    const commands = [];
    const { ctx, page } = await open(commands);
    try {
      const card = page.getByRole("region", { name: "Erreur de Claude" });
      await card.getByText("Claude n’a pas pu répondre").waitFor();
      await card.getByText("Claude a renvoyé une erreur. Réessayez.", { exact: true }).waitFor();
      assert.equal(await card.getByText("spawn EACCES").isVisible(), false, "détail replié");
      assert.notEqual(await card.evaluate((el) => getComputedStyle(el).backgroundColor), await page.locator(".bclaude__main, main").first().evaluate((el) => getComputedStyle(el).backgroundColor));
      // Les jetons du système : fond `--danger-tint`, cause en 13 px, titre en 13 px / 500.
      const look = await card.evaluate((el) => {
        const ref = document.createElement("div");
        ref.style.background = "var(--danger-tint)";
        el.append(ref);
        const tint = getComputedStyle(ref).backgroundColor;
        ref.remove();
        const head = getComputedStyle(el.querySelector(".v2-error__head"));
        return [getComputedStyle(el).backgroundColor === tint, getComputedStyle(el.querySelector(".v2-error__cause")).fontSize, head.fontSize, head.fontWeight];
      });
      assert.deepEqual(look, [true, "13px", "13px", "500"]);
      assert.equal(await page.locator(".v2-actions[role=group]").count(), 0, "pas de barre « Copier » sous une erreur");

      await card.getByRole("button", { name: "Demander à une autre IA" }).click();
      const menu = page.getByRole("menu", { name: "Relancer avec" });
      assert.equal(await menu.getByRole("menuitem", { name: "Claude" }).count(), 0, "pas l'IA qui a échoué");
      await menu.getByText("Aucune autre IA disponible.").waitFor();
      await page.keyboard.press("ArrowDown");
      // Menu vide : il a le focus, Échap le ferme quand même.
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      await card.getByRole("button", { name: "Relancer" }).click();
      await page.getByText("Réponse locale du fournisseur simulé.").waitFor();
      assert.equal(sends(commands).length, 1);
      assert.equal(sends(commands)[0].text, "Calcule la TVA sur 4 260 € HT.");
    } finally {
      await ctx.close();
    }
  });

  it("débat dont le juge échoue : la carte seule, sans barre d'une réponse réussie", async () => {
    const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
    try {
      const now = Date.now();
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
        .run("er-5", "Juge en échec", "debate", new Date(now - 60_000).toISOString(), new Date(now).toISOString());
      const msg = db.prepare(`INSERT INTO messages
        (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      msg.run("er-5-u", "er-5", "user", "user", "Vous", 1, 0, "Quel bois ?", "done", "{}", new Date(now - 50_000).toISOString(), null);
      msg.run("er-5-1", "er-5", "assistant", "claude", "Claude", 1, 1, "Du chêne.", "done", "{}", new Date(now - 40_000).toISOString(), null);
      msg.run("er-5-2", "er-5", "assistant", "gemini", "Gemini", 1, 1, "Du frêne.", "done", "{}", new Date(now - 39_000).toISOString(), null);
      msg.run("er-5-j", "er-5", "judge", "claude", "Claude (juge)", 1, 3, "⚠️ Claude n'a pas répondu à temps. Réessayez.", "error", "{}", new Date(now - 30_000).toISOString(), null);
    } finally {
      db.close();
    }
    const { ctx, page } = await open([]);
    try {
      await page.getByRole("region", { name: "Erreur de Claude (juge)" }).waitFor();
      assert.equal(await page.getByRole("group", { name: "Actions sur la réponse de Claude (juge)" }).count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("IA écartée après son échec : pas de Relancer voué au refus, l'autre IA reste proposée", async () => {
    seed("er-6", [["⚠️ Claude n'a pas répondu à temps. Réessayez.", {}]]);
    const { ctx, page } = await open([]);
    try {
      const card = page.getByRole("region", { name: "Erreur de Claude" });
      await card.getByRole("button", { name: "Relancer" }).waitFor();
      // Le serveur marque l'IA en échec comme non prête : la liste suivante l'écarte.
      await page.route("**/api/connectors", async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.connectors = json.connectors.map((c) => (c.id === "claude" ? { ...c, request_ready: false } : c));
        await route.fulfill({ response, json });
      });
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
      await card.getByRole("button", { name: "Demander à une autre IA" }).waitFor();
      assert.equal(await card.getByRole("button", { name: "Relancer" }).count(), 0);
      // Même chose quand l'IA en échec est rétablie mais qu'une autre IA de l'équipe enregistrée ne l'est pas.
      const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
      try {
        db.prepare("UPDATE messages SET meta=? WHERE id=?").run(JSON.stringify({ participant_ids: ["claude", "codex"] }), "er-6-u");
      } finally {
        db.close();
      }
      await page.unroute("**/api/connectors");
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
      await card.getByRole("button", { name: "Demander à une autre IA" }).waitFor();
      assert.equal(await card.getByRole("button", { name: "Relancer" }).count(), 0, "codex n'est pas prête dans le labo");
    } finally {
      await ctx.close();
    }
  });

  it("une IA en pause (statut cooldown) : même carte d'erreur", async () => {
    seed("er-3", [["⚠️ Claude est en pause jusqu'à 16 h 53.", {}]], "cooldown");
    const { ctx, page } = await open([]);
    try {
      const card = page.getByRole("region", { name: "Erreur de Claude" });
      await card.getByText("Claude est en pause jusqu'à 16 h 53.", { exact: true }).waitFor();
      await card.getByRole("button", { name: "Relancer" }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("arrêtée en direct : la réponse interrompue reste une réponse, sans carte d'erreur", async () => {
    seed("er-4", [["Réponse précédente.", {}]], "done");
    const { ctx, page } = await open([]);
    try {
      const box = page.getByRole("textbox", { name: "Message au conseil" });
      await box.fill("E2E_STOP_PROBE à arrêter");
      await box.press("Enter");
      await page.getByText("Génération simulée en cours.").waitFor();
      await page.getByRole("button", { name: "Arrêter", exact: true }).click();
      await page.getByRole("button", { name: "Envoyer", exact: true }).waitFor();
      await page.getByText("Réponse interrompue", { exact: false }).waitFor();
      assert.equal(await page.locator(".v2-error").count(), 0);
      await page.locator(".v2-turn").last().getByRole("button", { name: "Copier" }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("une réponse interrompue par vous reste une réponse, avec sa barre d'actions", async () => {
    seed("er-2", [["Début de calcul.\n\n⏹️ Réponse interrompue par l’utilisateur.", { user_aborted: true }]]);
    const { ctx, page } = await open([]);
    try {
      await page.getByText("Début de calcul.").waitFor();
      assert.equal(await page.getByRole("region", { name: "Erreur de Claude" }).count(), 0);
      await page.getByRole("group", { name: "Actions sur la réponse de Claude" }).getByRole("button", { name: "Copier" }).waitFor();
    } finally {
      await ctx.close();
    }
  });
});
