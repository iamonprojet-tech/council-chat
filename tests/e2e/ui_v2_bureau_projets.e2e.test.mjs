// Interface v2, « Le bureau » par projet (décision D4) : choix du projet (ou « Tous »), mémorisé ;
// dans la vue d'un projet, seules les IA qu'un travail réel de ce projet nomme y travaillent, les
// autres restent assises « au repos » ; changement instantané, sans requête ni marche ; plaque de
// projet à côté du nom de l'IA en vue « Tous » (elle cède aux bulles et aux noms).
// Labo : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, goBureau, openBureau, startDebate, json, row } from "./ui_v2_bureau_lab.mjs";

setupLab(8912);

const PROJECTS = [{ id: "p-devis", name: "Devis Perrin" }, { id: "p-site", name: "Site vitrine" }];
/** Projets simulés ; le run de Claude et le débat (`conv-debat`) sont rattachés au projet « Devis Perrin » (le reste n'a pas de projet). */
const withProjects = async (p) => {
  await p.route(/\/api\/projects(?:\?|$)/, (r) => json(r, { projects: PROJECTS }));
  await p.route(/\/api\/conversations\?scope=active/, async (r) => {
    const body = await (await r.fetch()).json();
    json(r, { ...body, conversations: [...body.conversations, { id: "conv-debat", title: "Débat", project_id: "p-devis", updated_at: new Date(0).toISOString() }] });
  });
  await p.route(/\/api\/agentic\/runs\?status=running/, async (r) => {
    const body = await (await r.fetch()).json();
    json(r, { ...body, runs: body.runs.map((x) => (x.id === "b-claude" ? { ...x, project_id: "p-devis" } : x)) });
  });
};
const bubble = (page, key) => page.locator(`span:has(> .v2-otag-at > .v2-otag[data-agent="${key}"]) > .v2-obub`);
/** Plaques visibles qui touchent une bulle visible, un nom ou une autre plaque visible. */
function covered() {
  const box = (el) => el.getBoundingClientRect();
  const on = (el) => getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
  const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const plaques = [...document.querySelectorAll(".v2-oproj")].filter(on).map(box);
  const others = [...document.querySelectorAll(".v2-obub")].filter((el) => !el.hidden && el.style.opacity !== "0" && on(el)).map(box)
    .concat([...document.querySelectorAll(".v2-otag")].map(box));
  return plaques.filter((p, i) => others.some((o) => hit(p, o)) || plaques.some((q, j) => j !== i && hit(p, q))).length;
}
const statuses = (page) => page.locator(".v2-otag[data-agent]").evaluateAll((els) => Object.fromEntries(els.map((el) => [el.dataset.agent, el.dataset.status])));

function countFrames() {
  window.__frames = 0;
  let busy = false;
  const P = CanvasRenderingContext2D.prototype;
  for (const m of ["fillRect", "drawImage", "fill"]) {
    const orig = P[m];
    P[m] = function (...a) {
      if (this.canvas.isConnected && !busy) { busy = true; window.__frames++; queueMicrotask(() => { busy = false; }); }
      return orig.apply(this, a);
    };
  }
}

describe("interface v2 — Le bureau par projet", () => {
  it("projet choisi : ses IA au travail, les autres au repos ; instantané, mémorisé ; rien ne bouge au repos", async () => {
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => { await p.addInitScript(countFrames); await withProjects(p); } });
    try {
      const select = page.getByRole("combobox", { name: "Projet" });
      await page.locator(".v2-otag-at:has([data-agent='claude']) .v2-oproj").waitFor();
      await page.locator(".v2-otag[data-agent='kimi'][data-status='working']").waitFor();
      assert.deepEqual(await select.locator("option").allTextContents(), ["Tous les projets", "Devis Perrin", "Site vitrine"]);
      // « Tous » : chacun à sa place réelle ; plaque du projet à côté de Claude, « au repos » à côté de Codex.
      assert.deepEqual((await page.locator(".v2-oproj").allTextContents()).sort(), ["Devis Perrin", "au repos"], "Claude : son projet ; Codex : au repos");
      assert.equal((await statuses(page)).gemini, "waiting");
      assert.match(await page.locator(".v2-focus").first().innerText(), /Projet Devis Perrin/);
      await page.waitForTimeout(1_500);
      assert.equal(await page.evaluate(covered), 0, "plaques couvertes");
      // Changement de projet : aucun aller-retour réseau, la scène et la liste suivent aussitôt.
      const asked = [];
      page.on("request", (r) => { if (r.url().includes("/api/")) asked.push(r.url()); });
      await select.selectOption("p-devis");
      await page.waitForFunction(() => document.querySelector(".v2-otag[data-agent='gemini']")?.dataset.status === "idle", null, { timeout: 300 });
      assert.deepEqual(asked, []);
      assert.deepEqual(await statuses(page), { claude: "working", codex: "idle", deepseek: "idle", gemini: "idle", kimi: "idle" });
      // Au repos : sans bulle (point de contrôle 1), « au repos » à côté du nom ; aucune plaque de projet dans la vue d'un projet.
      assert.deepEqual(await page.locator(".v2-oproj").allTextContents(), ["au repos", "au repos", "au repos", "au repos"]);
      await page.waitForFunction(() => document.querySelector("span:has(> .v2-otag-at > .v2-otag[data-agent='gemini']) > .v2-obub")?.hidden, null, { timeout: 3_000 });
      assert.match(await row(page, "deepseek").innerText(), /à son poste[\s\S]*Au repos dans ce projet/);
      assert.match(await row(page, "gemini").innerText(), /Au repos dans ce projet/);
      // La portée est dite, et l'accord attendu hors de ce projet n'est pas caché.
      assert.equal(await page.locator(".v2-roster__head span").count(), 0);
      assert.match(await page.locator(".v2-roster__scope").innerText(), /^Vue du projet Devis Perrin : seules les IA qui y travaillent sont à l'œuvre\. Personne ne vous y attend ; 1 demande sans projet connu\.\s+Voir tous les projets$/);
      // Action réelle d'un autre travail : Gemini reste au repos ; celle du run du projet s'affiche chez Claude.
      box.socket.send(JSON.stringify({ type: "agentic.tool", runId: "b-gemini", agentIds: ["gemini"], fnName: "tavily__search", phase: "start", at: new Date().toISOString() }));
      box.socket.send(JSON.stringify({ type: "agentic.tool", runId: "b-claude", agentIds: ["claude"], fnName: "tavily__search", phase: "start", at: new Date().toISOString() }));
      await page.waitForFunction(() => document.querySelector("span:has(> .v2-otag-at > .v2-otag[data-agent='claude']) > .v2-obub")?.textContent.includes("cherche sur le web"), null, { timeout: 3_000 });
      assert.equal(await bubble(page, "gemini").isHidden(), true);
      assert.doesNotMatch(await row(page, "gemini").innerText(), /En ce moment/);
      await select.selectOption("p-site");
      assert.equal(await bubble(page, "claude").isHidden(), true, "une bulle du projet précédent disparaît immédiatement");
      await select.selectOption("p-devis");
      // Choix mémorisé dans ce navigateur.
      await page.reload({ waitUntil: "networkidle" });
      await goBureau(page, 1440);
      await page.locator(".v2-otag[data-agent='claude'][data-status='working']").waitFor();
      assert.equal(await page.getByRole("combobox", { name: "Projet" }).inputValue(), "p-devis");
      // Projet sans travail réel : tout le monde au repos, assis, écran éteint ; plus aucune image.
      await page.getByRole("combobox", { name: "Projet" }).selectOption("p-site");
      await page.locator(".v2-otag[data-agent='claude'][data-status='idle']").waitFor({ timeout: 300 });
      assert.deepEqual(new Set(Object.values(await statuses(page))), new Set(["idle"]));
      await page.waitForTimeout(800);
      const f0 = await page.evaluate(() => window.__frames);
      await page.waitForTimeout(2_000);
      assert.ok((await page.evaluate(() => window.__frames)) - f0 <= 1, "au repos : aucun rendu continu");
      assert.match(await page.locator(".v2-roster__scope").innerText(), /^Rien en cours dans Site vitrine\. Les IA connectées y sont au repos\./);
      await page.getByRole("button", { name: "Voir tous les projets" }).click();
      assert.equal(await page.getByRole("combobox", { name: "Projet" }).inputValue(), "");
      await page.locator(".v2-otag[data-agent='gemini'][data-status='waiting']").waitFor({ timeout: 300 });
      // Débat dans le projet, vue « Tous » : deux voisins en réunion, aucune plaque ne couvre un nom ni une bulle.
      startDebate(box);
      await page.locator(".v2-otag[data-agent='codex'][data-status='meeting']").waitFor();
      await page.waitForTimeout(1_000);
      assert.equal(await page.evaluate(covered), 0, "plaques couvertes en réunion");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("projet mémorisé qui n'existe plus : retour à « Tous » ; petite scène : projet dans la liste, pas sous les bulles", async () => {
    const { ctx, page, errors } = await openBureau({ width: 390, height: 844, before: async (p) => {
      await withProjects(p);
      await p.addInitScript(() => localStorage.setItem("boby.bureau.project", "p-disparu"));
    } });
    try {
      await page.getByRole("button", { name: "Scène" }).click();
      await page.locator(".v2-otag-at:has([data-agent='claude']) .v2-oproj").waitFor({ state: "attached" });
      assert.equal(await page.locator(".v2-otag-at:has([data-agent='codex']) .v2-oproj").isVisible(), false, "petite scène : plaques masquées");
      assert.equal(await page.getByRole("combobox", { name: "Projet" }).inputValue(), "");
      assert.equal((await statuses(page)).gemini, "waiting");
      assert.equal(await page.locator(".v2-otag-at:has([data-agent='claude']) .v2-oproj").isVisible(), false);
      assert.match(await row(page, "claude").innerText(), /à son poste · Devis Perrin/);
      assert.equal(await page.locator(".v2-roster__scope").count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("imprimante : ignore les fins hors projet, garde le projet après retrait et imprime en vue Tous", async () => {
    let removed = false;
    const { ctx, page, errors, box } = await openBureau({ before: async (p) => {
      await withProjects(p);
      await p.route(/\/api\/agentic\/runs\?status=running/, async (r) => {
        const body = await (await r.fetch()).json();
        return json(r, { ...body, runs: removed ? [] : body.runs.map((x) => ({ ...x, project_id: "p-devis" })) });
      });
      await p.addInitScript(() => {
        window.__prints = 0;
        window.__envelopes = 0;
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (...args) {
          if (this.canvas.isConnected && args[0].width === 14 && args[0].height === 10) window.__envelopes++;
          return draw.apply(this, args);
        };
        const original = CanvasRenderingContext2D.prototype.fillRect;
        CanvasRenderingContext2D.prototype.fillRect = function (x, y, w, h) {
          if (this.canvas.isConnected && x === 336 && y === 241 && w === 16) window.__prints++;
          return original.call(this, x, y, w, h);
        };
      });
    } });
    try {
      const select = page.getByRole("combobox", { name: "Projet" });
      await page.locator(".v2-otag[data-agent='claude'][data-status='working']").waitFor();
      await select.selectOption("p-site");
      removed = true;
      const done = () => box.socket.send(JSON.stringify({ type: "agentic.run", runId: "b-claude", status: "done" }));
      done();
      await page.waitForTimeout(900);
      assert.equal(await page.evaluate(() => window.__prints), 0, "autre projet : aucune feuille");
      await select.selectOption("p-devis");
      await page.locator(".v2-otag[data-agent='claude'][data-status='idle']").waitFor();
      done();
      await page.waitForFunction(() => window.__prints > 0);
      await select.selectOption("p-site");
      await page.waitForTimeout(100);
      const printed = await page.evaluate(() => window.__prints);
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => window.__prints), printed, "changer de projet arrête la feuille en cours");
      await select.selectOption("");
      await page.evaluate(() => { window.__prints = 0; });
      done();
      await page.waitForFunction(() => window.__prints > 0);
      box.socket.send(JSON.stringify({ type: "round.start", round: 2, links: [{ from: "claude", to: "gemini" }] }));
      await page.waitForFunction(() => window.__envelopes > 0);
      await select.selectOption("p-site");
      await page.waitForTimeout(100);
      const envelopes = await page.evaluate(() => window.__envelopes);
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => window.__envelopes), envelopes, "changer de projet arrête les enveloppes en vol");
      await select.selectOption("p-devis");
      await page.emulateMedia({ reducedMotion: "reduce" });
      done();
      await page.locator(".v2-office-link span").filter({ hasText: "Claude vous livre son travail" }).waitFor({ timeout: 1_500 });
      // Un arrêt hors du projet affiché reste connu après retrait des listes actives.
      removed = false;
      box.socket.send(JSON.stringify({ type: "agentic.run", runId: "b-claude", status: "running" }));
      await page.locator(".v2-otag[data-agent='claude'][data-status='working']").waitFor();
      await select.selectOption("p-site");
      box.socket.send(JSON.stringify({ type: "run.guard", surface: "agentic", runId: "b-claude", level: "stopped", reason: null }));
      await page.waitForTimeout(200);
      removed = true;
      const reread = page.waitForResponse(r => r.url().includes("/api/agentic/runs?status=running"));
      box.socket.send(JSON.stringify({ type: "agentic.run", runId: "b-claude", status: "cancelled" }));
      await reread;
      await page.waitForTimeout(100);
      await select.selectOption("p-devis");
      await page.waitForFunction(() => document.querySelector("span:has(> .v2-otag-at > .v2-otag[data-agent='claude']) > .v2-obub")?.textContent.includes("arrêt"), null, { timeout: 1500 });
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

  it("liens : la livraison d'un run du projet A ne se montre ni dans le projet B (mention en mouvement réduit), ni après changement de projet", async () => {
    const { ctx, page, errors, box } = await openBureau({ before: withProjects });
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const select = page.getByRole("combobox", { name: "Projet" });
      const mention = page.locator(".v2-office-link span");
      await page.locator(".v2-otag[data-agent='claude'][data-status='working']").waitFor();
      await select.selectOption("p-site");
      // Le run « b-claude » du projet « Devis Perrin » livre pendant que « Site vitrine » est affiché.
      box.socket.send(JSON.stringify({ type: "agentic.run", runId: "b-claude", status: "done" }));
      await page.waitForTimeout(600);
      assert.equal(await mention.count(), 0, "projet B : rien en cours, aucune mention");
      // Même lien, vu depuis son projet puis en vue « Tous » (mention encore récente) : montré.
      await select.selectOption("p-devis");
      await mention.first().waitFor({ timeout: 2_000 });
      assert.deepEqual(await mention.allTextContents(), ["Claude vous livre son travail"]);
      await select.selectOption("p-site");
      await page.waitForFunction(() => document.querySelectorAll(".v2-office-link span").length === 0, null, { timeout: 2_000 });
      await select.selectOption("");
      await mention.first().waitFor({ timeout: 2_000 });
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
