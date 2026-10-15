// Interface v2, écran « Le bureau » (spec 023), contre le vrai serveur de labo.
// Données semées : un run agentique en cours (Claude), un run qui attend votre
// accord (Gemini), un débat (Codex et Kimi, événements WebSocket), une IA en
// limite (DeepSeek), une IA non connectée (Grok), un workflow sans IA
// identifiée. Les connecteurs sont simulés : leur état de pause n'existe qu'en
// mémoire du serveur. Vérifie le placement par état, le déplacement sur un vrai
// changement d'état, l'animation qui tourne, la pause mémorisée, le mouvement
// réduit, la liste, le détail sans bouton de validation, l'arrêt confirmé,
// l'avatar, Halloween, le mobile 390 px et l'absence d'erreur JavaScript.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
let windowStart = 0;
let opensInWindow = 0;

before(async () => {
  harness = await startHarness({ port: 8898, fixtureConnector: true });
  seed();
  windowStart = Date.now();
}, { timeout: 120_000 });

/**
 * Le labo plafonne à 240 requêtes par minute et par session, en fenêtre fixe
 * ouverte par la première requête (au plus tôt `windowStart`). Chaque page du
 * bureau en consomme une bonne part (démarrage, relectures toutes les 8 s) :
 * au-delà de deux pages par fenêtre, on attend la suivante.
 */
async function rateWindow() {
  const elapsed = Date.now() - windowStart;
  if (opensInWindow >= 2 || elapsed >= 60_000) {
    const wait = 62_000 - (elapsed % 60_000);
    await new Promise((resolve) => setTimeout(resolve, wait));
    windowStart = Date.now() - 2_000;
    opensInWindow = 0;
  }
  opensInWindow += 1;
}

after(async () => {
  if (harness) await harness.close();
});

const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();

function seed() {
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    const run = db.prepare(`INSERT INTO agentic_runs
      (id,user_id,conversation_id,goal,model,status,iterations,tool_calls,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    run.run("b-claude", "bibi", "agentic:b1", "Rédiger le devis Perrin", "opus", "running", 3, 7, at(360_000), at(5_000));
    // Une réponse déjà commencée avant l'ouverture du bureau : relue depuis la conversation.
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("b-solo", "Relance Lefèvre", "direct", at(30_000), new Date(Date.now() + 3_600_000).toISOString());
    db.prepare(`INSERT INTO messages (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run("b-solo-1", "b-solo", "assistant", "kimi", "Kimi", 1, 1, "", "streaming", "{}", at(20_000));
    run.run("b-done", "bibi", "agentic:b3", "Migrer le cache", "openai/gpt-5", "done", 5, 12, at(900_000), at(600_000));
    run.run("b-gemini", "bibi", "agentic:b2", "Trier les e-mails du matin", "google/gemini-2.5-pro", "needs_confirm", 2, 3, at(3_600_000), at(60_000));
  } finally {
    db.close();
  }
}

const healthy = { ok: true, detail: "", available: true, authenticated: true, inference_tested: true, failed: false };
const connector = (id, displayName, extra = {}) => ({
  id, displayName, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false, supportsGroupDebate: true,
  supportsStreaming: true, enabled: true, request_ready: true, health: healthy, ...extra,
});
const CONNECTORS = () => [
  connector("claude", "Claude"), connector("codex", "Codex"), connector("gemini", "Gemini"), connector("kimi", "Kimi"),
  connector("deepseek_api", "DeepSeek (API)", { request_ready: false, health: { ...healthy, ok: false, failed: true, cooldownUntil: Date.now() + 40 * 60_000 } }),
  connector("grok_api", "Grok (API)", { enabled: false, request_ready: false }),
];
// En pause : seul état où la route d'arrêt existante interrompt vraiment le travail.
const WORKFLOW = { id: "wf-veille", title: "Veille des prix du chêne", status: "paused", current_step: 1, cost_usd: 0.04,
  dag: [{ description: "Chercher les tarifs" }, { description: "Comparer" }, { description: "Résumer" }] };

const json = (route, body) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });

/** Page v2 ouverte sur Le bureau, connecteurs simulés, socket interceptée pour y pousser des événements. */
async function goBureau(page, width) {
  const side = page.locator(".v2-side");
  if (width < 900) { await page.getByRole("button", { name: "Ouvrir le menu" }).click(); await page.waitForTimeout(400); }
  await side.getByRole("button", { name: "Travaux" }).click();
  if (width < 900) { await page.waitForTimeout(400); await page.getByRole("button", { name: "Ouvrir le menu" }).click(); await page.waitForTimeout(400); }
  await side.getByRole("button", { name: "Le bureau" }).click();
  await page.locator(".v2-roster").waitFor();
}

async function openBureau({ width = 1440, height = 900, before: prepare } = {}) {
  await rateWindow();
  const box = { socket: null, cancelled: [] };
  const { ctx, page } = await harness.newPage({
    width, height,
    beforeGoto: async (p) => {
      await p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: CONNECTORS() }));
      await p.route(/\/api\/workflows(?:\?|$)/, (r) => json(r, { ok: true, workflows: box.cancelled.length ? [] : [WORKFLOW] }));
      await p.route(/\/api\/workflows\/[^/]+\/cancel$/, (r) => { box.cancelled.push(r.request().url()); return json(r, { ok: true }); });
      await p.routeWebSocket(/\/ws$/, (ws) => { ws.connectToServer(); box.socket = ws; });
      if (prepare) await prepare(p);
    },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const r = await page.evaluate(async () => (await fetch("/api/settings/features", {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
  })).json());
  assert.equal(r.ok, true, JSON.stringify(r));
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(".bclaude.bclaude--v2 .bclaude__top");
  await goBureau(page, width);
  return { ctx, page, errors, box };
}

const created = (id, author, round, status = "streaming") => JSON.stringify({ type: "message.created", message: {
  id, conversation_id: "conv-debat", role: "assistant", author_id: author, author_name: author, tier: 1, round,
  content: "", status, meta: {}, thinking: null, created_at: new Date().toISOString(),
} });

function startDebate(box) {
  box.socket.send(created("m-codex", "codex", 2));
  box.socket.send(created("m-kimi", "kimi", 2));
}

const tag = (page, key) => page.locator(`.v2-otag[data-agent="${key}"]`);
const row = (page, key) => page.locator(`.v2-rrow[data-agent="${key}"]`);
const canvasShot = (page) => page.locator(".v2-office canvas").evaluate((c) => c.toDataURL());

describe("interface v2 — Le bureau", () => {
  it("chaque IA est placée par son état réel ; scène et liste disent la même chose", async () => {
    const { ctx, page, errors, box } = await openBureau();
    try {
      await assert.doesNotReject(page.getByRole("button", { name: "Le bureau" }).and(page.locator("[aria-current='page']")).waitFor());
      assert.match(await page.locator(".v2-tbar__h").innerText(), /Le bureau/);
      const status = async (key) => tag(page, key).getAttribute("data-status");
      await tag(page, "kimi").and(page.locator("[data-status='working']")).waitFor();
      assert.match(await row(page, "kimi").innerText(), /Répond dans une discussion/);
      startDebate(box);
      await tag(page, "codex").and(page.locator("[data-status='meeting']")).waitFor();
      assert.equal(await status("claude"), "working");
      assert.equal(await status("gemini"), "waiting");
      assert.equal(await status("kimi"), "meeting");
      assert.equal(await status("deepseek"), "cooldown");
      assert.equal(await tag(page, "grok").count(), 0, "une IA non connectée n'est pas dans la scène");
      // Bulles fixes en chasse fixe : tâche, tour, accord, reprise.
      const bubbles = await page.locator(".v2-obub").allInnerTexts();
      assert.ok(bubbles.includes("Rédiger le devis Perrin"), bubbles.join(" | "));
      assert.ok(bubbles.includes("tour 2"));
      assert.ok(bubbles.includes("en attente de votre accord"));
      assert.ok(bubbles.some((b) => /^en pause, reprise à \d+ h \d\d$/.test(b)), bubbles.join(" | "));
      assert.match(await page.locator(".v2-obub--wait").innerText(), /votre accord/);
      assert.match(await page.locator(".v2-obub").first().evaluate((el) => getComputedStyle(el).fontFamily), /Mono|mono/);
      // Liste « Qui fait quoi » : celle qui vous attend d'abord, les non connectées à part.
      assert.match(await row(page, "gemini").innerText(), /à votre porte[\s\S]*Trier les e-mails du matin : attend votre accord/);
      assert.match(await row(page, "deepseek").innerText(), /cuisine[\s\S]*reprise à/);
      assert.match(await row(page, "codex").innerText(), /salle de réunion[\s\S]*tour 2/);
      assert.match(await row(page, "claude").innerText(), /à son poste[\s\S]*Rédiger le devis Perrin/);
      assert.equal(await page.locator(".v2-rrow").first().getAttribute("data-agent"), "gemini");
      assert.match(await page.locator(".v2-roster").innerText(), /Non connectées\s*Grok/);
      assert.match(await page.locator(".v2-roster__head").innerText(), /1 vous attend/);
      assert.match(await page.locator(".v2-office canvas").getAttribute("aria-label"), /Gemini, à votre porte : Trier les e-mails/);
      // Aucune validation depuis le bureau.
      assert.equal(await page.getByRole("button", { name: /^(Valider|Approuver|Accepter)/ }).count(), 0);
      await page.getByRole("button", { name: "Voir dans À valider" }).first().click();
      await page.locator(".v2-tbar__h", { hasText: "À valider" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("une IA ne se déplace que sur un vrai changement d'état ; l'animation tourne", async () => {
    const { ctx, page, errors, box } = await openBureau();
    try {
      await tag(page, "codex").waitFor();
      const where = () => tag(page, "codex").evaluate((el) => (el.parentElement).style.left + " " + (el.parentElement).style.top);
      const atDesk = await where();
      await page.waitForTimeout(1_500);
      assert.equal(await where(), atDesk, "sans événement, aucun déplacement");
      // L'animation tourne (écran allumé, frappe) : deux images différentes.
      const a = await canvasShot(page);
      await page.waitForTimeout(700);
      assert.notEqual(await canvasShot(page), a);
      // Le débat commence : Codex marche vers la salle de réunion.
      startDebate(box);
      await tag(page, "codex").and(page.locator("[data-status='meeting']")).waitFor();
      await page.waitForTimeout(500);
      const walking = await where();
      assert.notEqual(walking, atDesk);
      await page.waitForFunction(() => {
        const el = document.querySelector('.v2-otag[data-agent="codex"]');
        return el !== null && parseFloat(el.parentElement.style.top) < 30;
      }, null, { timeout: 15_000 });
      // Fin du tour : retour au poste.
      box.socket.send(JSON.stringify({ type: "message.done", messageId: "m-codex", status: "done" }));
      box.socket.send(JSON.stringify({ type: "turn.complete", conversationId: "conv-debat" }));
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor();
      await page.waitForFunction((pos) => {
        const el = document.querySelector('.v2-otag[data-agent="codex"]');
        return el !== null && `${el.parentElement.style.left} ${el.parentElement.style.top}` === pos;
      }, atDesk, { timeout: 15_000 });
      // Limite atteinte en direct : Claude part à la cuisine.
      box.socket.send(JSON.stringify({ type: "cooldown", connectorId: "claude", connectorName: "Claude", reason: "quota", until: Date.now() + 600_000 }));
      await tag(page, "claude").and(page.locator("[data-status='cooldown']")).waitFor();
      // Coupure : la reconnexion relit les discussions en cours.
      const before = box.socket;
      startDebate(box);
      await tag(page, "codex").and(page.locator("[data-status='meeting']")).waitFor();
      await before.close();
      for (let i = 0; i < 50 && box.socket === before; i += 1) await page.waitForTimeout(100);
      assert.notEqual(box.socket, before, "socket rouverte");
      await tag(page, "codex").and(page.locator("[data-status='idle']")).waitFor();
      await tag(page, "kimi").and(page.locator("[data-status='working']")).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("pause des animations mémorisée ; mouvement réduit : scène figée", async () => {
    const { ctx, page, errors } = await openBureau();
    try {
      const pause = page.getByRole("button", { name: "Mettre en pause les animations" });
      await pause.click();
      const resume = page.getByRole("button", { name: "Reprendre les animations" });
      assert.equal(await resume.getAttribute("aria-pressed"), "true");
      const a = await canvasShot(page);
      await page.waitForTimeout(800);
      assert.equal(await canvasShot(page), a, "rien ne bouge en pause");
      await page.reload({ waitUntil: "networkidle" });
      await goBureau(page, 1440);
      await page.getByRole("button", { name: "Reprendre les animations" }).click();
      await page.getByRole("button", { name: "Mettre en pause les animations" }).waitFor();
      await page.emulateMedia({ reducedMotion: "reduce" });
      const frozen = page.getByRole("button", { name: "Reprendre les animations" });
      await frozen.waitFor();
      assert.equal(await frozen.isDisabled(), true);
      const b = await canvasShot(page);
      await page.waitForTimeout(800);
      assert.equal(await canvasShot(page), b);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("détail d'une IA : tâche, ouvrir le travail ; workflow sans IA : étapes, coût, arrêt confirmé", async () => {
    // Mission en relecture : son run agentique est terminé, il est relu pour garder l'IA (Codex).
    const mission = { id: "e-cache", goal: "Migrer le cache", status: "reviewing", phase: "review", agentic_run_id: "b-done", updated_at: new Date().toISOString() };
    const { ctx, page, errors, box } = await openBureau({ before: (p) => p.route(/\/api\/engine\/runs\?scope=active/, (r) => json(r, { ok: true, runs: [mission] })) });
    try {
      // Par défaut, le détail de l'IA au travail est ouvert.
      assert.equal(await row(page, "claude").getAttribute("aria-expanded"), "true");
      const focus = page.locator(".v2-focus", { hasText: "Rédiger le devis Perrin" });
      assert.match(await focus.innerText(), /3 itérations, 7 appels d'outils/);
      await tag(page, "codex").and(page.locator("[data-status='working']")).waitFor();
      await row(page, "codex").click();
      const missionFocus = page.locator(".v2-focus", { hasText: "Migrer le cache" });
      assert.match(await missionFocus.innerText(), /Relecture croisée[\s\S]*5 itérations, 12 appels d'outils/);
      // Clic sur un personnage de la scène : son détail.
      await tag(page, "gemini").click();
      assert.equal(await row(page, "gemini").getAttribute("aria-expanded"), "true");
      assert.equal(await tag(page, "gemini").getAttribute("aria-pressed"), "true");
      await row(page, "gemini").click();
      assert.equal(await row(page, "gemini").getAttribute("aria-expanded"), "false");
      // Clic sur le canvas, sur le personnage de Claude.
      const box2 = await page.locator(".v2-office canvas").boundingBox();
      const claudeSpot = { x: 58 + 8, y: 220 + 10 };
      await page.mouse.click(box2.x + (claudeSpot.x / 528) * box2.width, box2.y + (claudeSpot.y / 368) * box2.height);
      assert.equal(await row(page, "claude").getAttribute("aria-expanded"), "true");
      // Workflow : aucune IA ne le désigne.
      const wf = page.locator(".v2-rrow--task", { hasText: "Veille des prix du chêne" });
      await wf.click();
      const wfFocus = page.locator(".v2-focus", { hasText: "Chercher les tarifs" });
      assert.match(await wfFocus.innerText(), /Comparer[\s\S]*En pause[\s\S]*Coût de la tâche 0,04\s\$/);
      assert.equal(await wfFocus.getByRole("button", { name: "Ouvrir le travail" }).count(), 0, "aucun écran ne montre un workflow en pause");
      await wfFocus.getByRole("button", { name: "Arrêter" }).click();
      await wfFocus.getByRole("button", { name: "Annuler" }).click();
      assert.equal(box.cancelled.length, 0);
      await wfFocus.getByRole("button", { name: "Arrêter" }).click();
      await wfFocus.getByRole("button", { name: "Oui, arrêter" }).click();
      await page.locator(".v2-rrow--task").waitFor({ state: "detached" });
      assert.equal(box.cancelled.length, 1);
      assert.match(box.cancelled[0], /\/api\/workflows\/wf-veille\/cancel$/);
      // Ouvrir le travail : l'écran existant.
      await row(page, "claude").click();
      await page.locator(".v2-focus").getByRole("button", { name: "Ouvrir le travail" }).click();
      await page.locator(".v2-tbar__sub", { hasText: "Runs agentiques" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("arrêt refusé : message, rien de caché", async () => {
    const { ctx, page, errors } = await openBureau({ before: async (p) => {
      await p.route(/\/api\/workflows\/[^/]+\/cancel$/, (r) => r.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
    } });
    try {
      await page.locator(".v2-rrow--task").click();
      await page.getByRole("button", { name: "Arrêter" }).click();
      await page.getByRole("button", { name: "Oui, arrêter" }).click();
      await page.getByRole("alert").filter({ hasText: "L'arrêt n'a pas abouti" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("liste seule, mémorisée ; avatar du chef modifiable et mémorisé", async () => {
    const { ctx, page, errors } = await openBureau();
    try {
      await page.getByRole("button", { name: "Liste", exact: true }).click();
      assert.equal(await page.locator(".v2-office").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Liste", exact: true }).getAttribute("aria-pressed"), "true");
      await page.reload({ waitUntil: "networkidle" });
      await goBureau(page, 1440);
      assert.equal(await page.locator(".v2-office").count(), 0, "vue liste mémorisée");
      await page.getByRole("button", { name: "Modifier mon avatar" }).click();
      const dialog = page.getByRole("dialog", { name: "Modifier mon avatar" });
      await dialog.getByRole("button", { name: "Bouclés longs" }).click();
      await dialog.getByRole("button", { name: "Teint 5" }).click();
      await dialog.getByRole("button", { name: "Cheveux 4" }).click();
      await dialog.getByRole("button", { name: "Haut 3" }).click();
      await dialog.getByRole("button", { name: "Sans lunettes" }).click();
      assert.equal(await dialog.getByRole("button", { name: "Avec lunettes" }).getAttribute("aria-pressed"), "true");
      await dialog.getByRole("button", { name: "Au hasard" }).click();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      assert.equal(await dialog.count(), 0);
      assert.equal(await page.evaluate(() => localStorage.getItem("boby.bureau.avatar.v1")), null, "annuler n'enregistre rien");
      await page.getByRole("button", { name: "Modifier mon avatar" }).click();
      await dialog.getByRole("button", { name: "Bouclés longs" }).click();
      await dialog.getByRole("button", { name: "Enregistrer" }).click();
      assert.match(await page.evaluate(() => localStorage.getItem("boby.bureau.avatar.v1")), /"style":"curlylong"/);
      await page.getByRole("button", { name: "Scène" }).click();
      await page.getByRole("button", { name: "Vous, à votre bureau : modifier mon avatar" }).click();
      assert.equal(await dialog.getByRole("button", { name: "Bouclés longs" }).getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Escape");
      assert.equal(await dialog.count(), 0);
      // Clic sur le chef dans la scène.
      const b = await page.locator(".v2-office canvas").boundingBox();
      await page.mouse.click(b.x + ((64 + 8) / 528) * b.width, b.y + ((62 + 8) / 368) * b.height);
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("décor de saison : Halloween du 24 au 31 octobre (heure de Paris), désactivable et mémorisé", async () => {
    const { ctx, page, errors } = await openBureau({ before: (p) => p.clock.setFixedTime(new Date("2026-10-28T19:12:00+01:00")) });
    try {
      const on = page.getByRole("button", { name: "Décor Halloween activé" });
      assert.equal(await on.getAttribute("aria-pressed"), "true");
      await page.getByRole("button", { name: "Mettre en pause les animations" }).click();
      const a = await canvasShot(page);
      await on.click();
      await page.getByRole("button", { name: "Décor Halloween désactivé" }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("boby.bureau.events")), "0");
      assert.notEqual(await canvasShot(page), a, "citrouilles et toiles retirées");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
    const n = await openBureau({ before: (p) => p.clock.setFixedTime(new Date("2026-12-10T10:00:00+01:00")) });
    try {
      await n.page.getByRole("button", { name: "Décor de Noël activé" }).waitFor();
      assert.deepEqual(n.errors, []);
    } finally {
      await n.ctx.close();
    }
    const off = await openBureau({ before: (p) => p.clock.setFixedTime(new Date("2026-11-10T10:00:00+01:00")) });
    try {
      assert.equal(await off.page.getByRole("button", { name: "Décor de saison" }).getAttribute("aria-pressed"), "false");
    } finally {
      await off.ctx.close();
    }
  });

  it("mobile 390 px : liste d'abord, scène à l'échelle, rien ne déborde, cibles de 44 px", async () => {
    const { ctx, page, errors } = await openBureau({ width: 390, height: 844 });
    try {
      assert.equal(await page.locator(".v2-office").count(), 0, "liste par défaut sous 640 px");
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(await overflow(), false);
      for (const el of await page.locator(".v2-rrow, .v2-seg button, .v2-qbtn").all()) {
        const r = await el.boundingBox();
        assert.ok(r.height >= 44, `cible trop petite : ${r.height}`);
      }
      await page.getByRole("button", { name: "Scène" }).click();
      const canvas = await page.locator(".v2-office canvas").boundingBox();
      assert.ok(canvas.width <= 390 && canvas.width > 300);
      assert.equal(await overflow(), false);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
