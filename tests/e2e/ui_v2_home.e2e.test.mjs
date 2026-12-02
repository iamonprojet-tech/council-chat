// Interface v2, « Accueil » en tableau de bord, contre le vrai serveur de labo :
// arrivée par défaut, tâches semées en base (run agentique qui attend, mission,
// workflows), filtres, panneau de détail et arrêt confirmé, projets dépliés,
// jauges et courbe lisibles au clavier, compteur « À valider » de /api/day,
// demande saisie envoyée directement (détails : ui_v2_home_demande), sombre, 390 px sans débordement.
// Les relevés de quotas et les dépenses par jour n'existent pas en labo (ni
// fournisseur ni historique) : ces deux lectures sont servies par le test.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ v3: false, port: 8941, fixtureConnector: true });
  seed();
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

const MIN = 60_000;
const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();
const later = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();

const quotas = () => ({
  ok: true,
  providers: [
    {
      id: "claude", name: "Claude", mode: "abonnement", plan: "max",
      windows: [
        { label: "Session de 5 h", used_pct: 40, resets_at: later(2 * 60 * MIN) },
        { label: "Semaine", used_pct: 85, resets_at: later(3 * 24 * 60 * MIN) },
      ],
      spent_today_usd: 0.12, spent_month_usd: 3.2, source: "releve", read_at: at(2 * MIN),
    },
    {
      id: "deepseek_api", name: "DeepSeek", mode: "cle_api", windows: [], balance: { amount: 0.5, currency: "USD" },
      cap_month_usd: 15, spent_today_usd: null, spent_month_usd: null, source: "releve", read_at: at(MIN),
    },
  ],
  today: { spent_usd: 0.18, limit_usd: 3, limit_spent_usd: 0.18 },
  month: { spent_usd: 4.12 },
  timezone: "Europe/Paris",
  limit_timezone: "UTC",
});

function costs() {
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    days.push({ date: new Date(Date.now() - i * 24 * 60 * MIN).toISOString().slice(0, 10), estimatedUsd: [0.1, 0.4, 0.2, 0, 0.3, 0.6, 0.18][6 - i] });
  }
  return { basis: "persisted_messages_estimate_v1", timezone: "UTC", days, totalEstimatedUsd: 1.78, dailyBudgetUsd: 3, agentCostsUsd: [0, 0, 0, 0, 0, 0.05, 0] };
}

/** Deux projets, un run agentique qui attend un accord, une mission, deux workflows en cours, deux demandes. */
function seed() {
  const db = new DatabaseSync(harness.dbPath);
  try {
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
      .run("home-c1", "Atelier", "direct", at(90 * MIN), at(90 * MIN));
    db.prepare("INSERT INTO messages (id,conversation_id,role,author_id,author_name,content,status,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("home-historique", "home-c1", "user", "user", "Vous", "Demande précédente de la fixture", "done", at(90 * MIN));
    const project = db.prepare("INSERT INTO projects(id,name,created_at,updated_at,last_workflow_id) VALUES(?,?,?,?,?)");
    project.run("home-p-garnier", "Cuisine Garnier", at(5 * MIN), at(5 * MIN), null);
    project.run("home-p-perrin", "Salle de bain Perrin", at(10 * MIN), at(10 * MIN), "home-wf-perrin");

    const dag = (labels) => JSON.stringify(labels.map((description) => ({ tool_id: "fs.write", args: {}, description })));
    const wf = db.prepare(`INSERT INTO workflows
      (id,user_id,title,goal,dag_json,status,current_step,cost_usd,created_at,started_at) VALUES(?,?,?,?,?,?,?,?,?,?)`);
    wf.run("home-wf-perrin", "bibi", "Poser la crédence", "Poser la crédence",
      dag(["Mesurer le mur", "Commander le carrelage", "Préparer le support", "Poser et jointer"]), "running", 2, 0, at(7 * MIN), at(6 * MIN));
    // Proposition numérotée depuis 1, en pause : la seule sorte de workflow qu'« Arrêter » arrête vraiment.
    wf.run("home-wf-photos", "bibi", "Ranger les photos du chantier", "Ranger les photos du chantier",
      JSON.stringify([{ index: 1, tool_id: "fs.move", args: {}, description: "Trier" }, { index: 2, tool_id: "fs.move", args: {}, description: "Renommer" }]),
      "paused", 1, 0, at(3 * MIN), at(3 * MIN));
    // En pause sur un point de contrôle (confirm_id) : il attend la décision de l'utilisateur.
    db.prepare(`INSERT INTO workflows
      (id,user_id,title,goal,dag_json,status,current_step,confirm_id,cost_usd,created_at,started_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run("home-wf-devis", "bibi", "Envoyer le devis Perrin", "Envoyer le devis Perrin",
        dag(["Préparer le courriel", "Envoyer"]), "paused", 1, "home-cf-1", 0, at(2 * MIN), at(2 * MIN));
    db.prepare("INSERT INTO project_workflows(project_id,workflow_id,order_index,created_at) VALUES(?,?,?,?)")
      .run("home-p-perrin", "home-wf-perrin", 0, at(7 * MIN));
    const step = db.prepare(`INSERT INTO workflow_steps
      (id,workflow_id,step_index,tool_id,status,started_at,finished_at) VALUES(?,?,?,?,?,?,?)`);
    step.run("home-s0", "home-wf-perrin", 0, "fs.write", "done", at(6 * MIN), at(5 * MIN));
    step.run("home-s1", "home-wf-perrin", 1, "fs.write", "done", at(5 * MIN), at(4 * MIN));
    step.run("home-s2", "home-wf-perrin", 2, "fs.write", "running", at(4 * MIN), null);

    db.prepare(`INSERT INTO agentic_runs
      (id,user_id,conversation_id,goal,model,status,iterations,tool_calls,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run("home-ar-mails", "bibi", "home-c1", "Trier les e-mails du matin", "claude-sonnet", "needs_confirm", 2, 3, at(60 * MIN), at(55 * MIN));
    db.prepare(`INSERT INTO engine_runs
      (id,conversation_id,project_id,goal,status,phase,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`)
      .run("home-m-garnier", "home-c1", "home-p-garnier", "Chiffrer la cuisine Garnier", "executing", "execute", at(4 * MIN), at(2 * MIN));

    const approval = db.prepare(`INSERT INTO approvals(id,kind,ref_id,subject,payload_json,status,created_at)
      VALUES(?,?,?,?,?,?,?)`);
    approval.run("home-q1", "question", "home-c1", "Quel ton pour la relance de M. Lefèvre ?",
      JSON.stringify({ conversation_id: "home-c1", question: "Quel ton pour la relance de M. Lefèvre ?", options: [] }), "pending", at(2 * MIN));
    approval.run("home-a1", "deploy", "job-home", "Publier la note de version", "{}", "pending", at(4 * MIN));
  } finally {
    db.close();
  }
}

// Le réglage est global au labo : allumé une fois (une seule session par fichier).
let v2On = false;
async function openHome(opts = {}) {
  const { theme = "light", quotasDelayMs = 0, ...rest } = opts;
  const opened = await harness.newPage({
    ...rest,
    beforeGoto: async (p) => {
      await p.addInitScript((t) => {
        localStorage.setItem("boby.claudeTheme", t);
        localStorage.setItem("boby.claudeSys", "0");
      }, theme);
      await p.route("**/api/usage/quotas", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, quotasDelayMs));
        await route.fulfill({ json: quotas() });
      });
      await p.route("**/api/usage/costs", (route) => route.fulfill({ json: costs() }));
    },
  });
  if (!v2On) {
    const r = await api(opened.page, "POST", "/api/settings/features", { key: "ui.v2.enabled", value: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    v2On = true;
    await opened.page.reload({ waitUntil: "domcontentloaded" });
  }
  await opened.page.locator(".v2h-runs").waitFor();
  return opened;
}

/** Texte lu à l'écran, espaces insécables (typographie française) ramenées à l'espace simple. */
const text = async (loc) => (await loc.textContent()).replace(/[\u00a0\u202f]/g, " ");
const row = (page, title) => page.locator(".v2h-run", { hasText: title });
const tbar = (page) => page.locator(".v2-tbar");

describe("interface v2 : accueil en tableau de bord", () => {
  it("arrivée par défaut : tâches, compteur À valider, filtres, demande envoyée directement", async () => {
    const { ctx, page } = await openHome();
    try {
      assert.equal(await tbar(page).locator(".v2-tbar__h").textContent(), "Accueil");
      await page.getByRole("heading", { name: "Tableau de bord", level: 1 }).waitFor();
      assert.equal(await page.locator("h1").count(), 1);

      const mails = row(page, "Trier les e-mails du matin");
      await mails.getByText("attend votre accord").waitFor();
      await mails.getByRole("button", { name: "Voir : Trier les e-mails du matin" }).waitFor();
      await row(page, "Poser la crédence").getByText("étape 3 sur 4").waitFor();
      assert.match(await row(page, "Poser la crédence").textContent(), /Salle de bain Perrin/);
      await row(page, "Chiffrer la cuisine Garnier").getByText("exécution, étape 2 sur 5").waitFor();
      assert.equal(await page.locator(".v2h-run__cost").count(), 0, "aucune colonne de coût sans coût suivi");

      const filters = page.getByRole("group", { name: "Filtrer les tâches" });
      const shown = () => page.locator(".v2h-run .v2h-run__t b").allTextContents();
      await filters.getByRole("button", { name: /^M’attend/ }).click();
      assert.deepEqual(await shown(), ["Trier les e-mails du matin", "Envoyer le devis Perrin", "Ranger les photos du chantier"]);
      assert.equal(await filters.getByRole("button", { name: /^M’attend/ }).getAttribute("aria-pressed"), "true");
      await filters.getByRole("button", { name: /^En cours/ }).click();
      assert.equal((await shown()).includes("Trier les e-mails du matin"), false);
      assert.equal((await shown()).length, 2);
      await filters.getByRole("button", { name: /^Tout/ }).click();
      assert.equal((await shown()).length, 5);

      const total = (await api(page, "GET", "/api/day")).to_validate.total;
      assert.ok(total >= 2, `au moins les deux demandes semées (${total})`);
      await page.getByRole("button", { name: `${total} demandes vous attendent`, exact: true }).click();
      assert.equal(await tbar(page).locator(".v2-tbar__h").textContent(), "À valider");

      await page.locator(".v2-side").getByRole("button", { name: /^Accueil/ }).click();
      const ask = page.getByRole("textbox", { name: "Nouvelle demande" });
      await ask.fill("Comparer trois devis de carrelage");
      await ask.press("Enter");
      await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor();
      assert.equal(await page.locator(".bclaude__dock textarea").first().inputValue(), "", "envoyée, pas laissée en brouillon");
    } finally {
      await ctx.close();
    }
  });

  it("panneau de détail : étapes, journal, clavier, arrêt d'un workflow en pause seulement, avec confirmation", async () => {
    const { ctx, page } = await openHome();
    try {
      const main = row(page, "Poser la crédence").locator(".v2h-run__main");
      await main.focus();
      await page.keyboard.press("Enter");
      const panel = page.getByRole("dialog", { name: "Poser la crédence" });
      await panel.waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "v2h-panel-h", "focus sur le titre du panneau");
      const steps = panel.locator(".v2h-steps li");
      await steps.first().waitFor();
      assert.deepEqual(await steps.evaluateAll((els) => els.map((e) => e.dataset.state)), ["done", "done", "current", "todo"]);
      await panel.locator(".v2h-journal").getByText("Commander le carrelage : terminée").waitFor();
      assert.equal(await panel.getByRole("button", { name: "Ouvrir" }).count(), 0, "les workflows n'ont pas d'écran");

      assert.equal(await panel.getByRole("button", { name: "Arrêter" }).count(), 0, "un workflow en cours ne s'arrête pas d'ici");

      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      assert.equal(await main.evaluate((el) => el === document.activeElement), true, "focus rendu à la ligne");

      // Run agentique : le panneau ouvre son écran, pas d'arrêt.
      await row(page, "Trier les e-mails du matin").locator(".v2h-run__main").click();
      const agentic = page.getByRole("dialog", { name: "Trier les e-mails du matin" });
      await agentic.getByRole("button", { name: "Ouvrir" }).waitFor();
      assert.equal(await agentic.getByRole("button", { name: "Arrêter" }).count(), 0);
      await agentic.getByRole("button", { name: "Fermer le détail" }).click();

      // Point de contrôle : « Voir » ouvre le panneau, la décision s'y prend (bandeau d'approbation existant).
      await row(page, "Envoyer le devis Perrin").getByRole("button", { name: "Voir : Envoyer le devis Perrin" }).click();
      const devis = page.getByRole("dialog", { name: "Envoyer le devis Perrin" });
      await devis.getByRole("button", { name: /Approuver/ }).waitFor();
      await devis.getByRole("button", { name: /Refuser/ }).waitFor();
      await devis.getByRole("button", { name: "Fermer le détail" }).click();

      // Workflow en pause : étapes par index explicite, arrêt confirmé.
      await row(page, "Ranger les photos du chantier").locator(".v2h-run__main").click();
      const photos = page.getByRole("dialog", { name: "Ranger les photos du chantier" });
      const photoSteps = photos.locator(".v2h-steps li");
      await photoSteps.first().waitFor();
      assert.deepEqual(await photoSteps.evaluateAll((els) => els.map((e) => e.dataset.state)), ["current", "todo"]);
      await photos.getByRole("button", { name: "Arrêter" }).click();
      const confirm = page.getByRole("alertdialog", { name: "Confirmer l’arrêt" });
      assert.equal(await confirm.getByRole("button", { name: "Annuler" }).evaluate((el) => el === document.activeElement), true, "focus sur Annuler");
      await page.keyboard.press("Enter");
      await confirm.waitFor({ state: "detached" });
      assert.equal((await api(page, "GET", "/api/workflows/home-wf-photos")).workflow.status, "paused", "rien d'arrêté sans confirmation");
      await photos.getByRole("button", { name: "Arrêter" }).click();
      let cancels = 0;
      await page.route("**/api/workflows/home-wf-photos/cancel", async (route) => {
        cancels += 1;
        await new Promise((resolve) => setTimeout(resolve, 800));
        return route.fallback();
      });
      await page.getByRole("alertdialog").getByRole("button", { name: "Oui, arrêter" }).dblclick();
      await photos.getByText("Workflow arrêté.").waitFor();
      assert.equal((await api(page, "GET", "/api/workflows/home-wf-photos")).workflow.status, "cancelled");
      assert.equal(cancels, 1, "un seul arrêt envoyé");
      await photos.getByText("Cette tâche n’est plus en cours.").waitFor({ timeout: 15_000 });
      assert.equal(await photos.getByRole("button", { name: "Arrêter" }).count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("projets dépliables, jauges et courbe des dépenses lisibles au clavier", async () => {
    const { ctx, page } = await openHome();
    try {
      const perrin = page.getByRole("button", { name: /^Salle de bain Perrin/ });
      assert.equal(await perrin.getAttribute("aria-expanded"), "false");
      assert.match(await perrin.textContent(), /2 sur 4/);
      assert.match(await perrin.textContent(), /Préparer le support/);
      await perrin.click();
      assert.equal(await perrin.getAttribute("aria-expanded"), "true");
      const more = page.locator(`[id="${await perrin.getAttribute("aria-controls")}"]`);
      await more.getByRole("button", { name: "Poser la crédence" }).click();
      await page.getByRole("dialog", { name: "Poser la crédence" }).waitFor();
      await page.keyboard.press("Escape");
      const garnier = page.getByRole("button", { name: /^Cuisine Garnier/ });
      assert.match(await garnier.textContent(), /1 sur 5/);
      await garnier.press("Enter");
      await page.locator(`[id="${await garnier.getAttribute("aria-controls")}"]`).getByText("Dernière mission : exécution").waitFor();
      assert.equal(await perrin.getAttribute("aria-expanded"), "false", "un seul projet déplié");

      const meter = page.getByRole("meter", { name: /^Claude/ });
      assert.equal(await meter.getAttribute("aria-valuenow"), "15");
      assert.equal(await meter.locator(".v2h-gauge--low").count(), 1, "terracotta sous 20 %");
      const tip = page.locator(`[id="${await meter.getAttribute("aria-describedby")}"]`);
      assert.equal(await tip.evaluate((el) => getComputedStyle(el).visibility), "hidden");
      await meter.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await page.waitForFunction((id) => getComputedStyle(document.getElementById(id)).opacity === "1", await meter.getAttribute("aria-describedby"));
      assert.match(await text(tip), /Session de 5 h : 60 % restant, remise à zéro/);
      assert.match(await text(tip), /relevé il y a 2 min/);
      await page.locator(".v2h-crow", { hasText: "DeepSeek" }).getByRole("button", { name: "Recharger" }).waitFor();

      const spark = page.getByRole("group", { name: /Courbe des dépenses/ });
      await spark.focus();
      const sparkTip = page.locator(".v2h-spark__tip");
      await page.waitForFunction(() => document.querySelector(".v2h-spark__tip")?.dataset.show === "true");
      assert.match(await text(sparkTip), /0,18 \$ estimés pour vos conversations/);
      await page.keyboard.press("ArrowLeft");
      assert.match(await text(sparkTip), /0,60 \$ estimés pour vos conversations, 0,05 \$ pour les agents/);
      await page.keyboard.press("Home");
      assert.match(await text(sparkTip), /0,10 \$/);
      await page.keyboard.press("Tab");
      assert.equal(await sparkTip.getAttribute("data-show"), "false");

      // Une demande traitée ailleurs : au retour sur l'accueil, le compteur suit tout de suite.
      const before = (await api(page, "GET", "/api/day")).to_validate.total;
      const db = new DatabaseSync(harness.dbPath);
      try {
        db.prepare("UPDATE approvals SET status = 'approved' WHERE id = 'home-a1'").run();
      } finally {
        db.close();
      }
      await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
      await page.locator(".v2-side").getByRole("button", { name: /^Accueil/ }).click();
      const label = before - 1 === 1 ? "1 demande vous attend" : `${before - 1} demandes vous attendent`;
      await page.getByRole("button", { name: label, exact: true }).waitFor({ timeout: 4_000 });
    } finally {
      await ctx.close();
    }
  });

  it("sombre, 390 px : aucun débordement, panneau plein écran, mouvement réduit respecté", async () => {
    const { ctx, page } = await openHome({ width: 390, height: 844, theme: "dark" });
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForSelector(".bclaude--v2.dark .v2h");
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok((await overflow()) <= 1, "pas de débordement horizontal");
      const wide = await page.evaluate(() => [...document.querySelectorAll(".v2h *")]
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1 && el.offsetParent !== null)
        .map((el) => el.className).slice(0, 5));
      assert.deepEqual(wide, [], "aucun élément hors de l'écran");
      assert.equal(await page.locator(".v2h__side").evaluate((el) => getComputedStyle(el).borderLeftStyle), "none");

      await row(page, "Poser la crédence").locator(".v2h-run__main").click();
      const panel = page.getByRole("dialog", { name: "Poser la crédence" });
      await panel.waitFor();
      const box = await panel.boundingBox();
      assert.ok(box.x <= 1 && box.width <= 391, `panneau plein écran (${box.x}, ${box.width})`);
      assert.equal(await panel.evaluate((el) => getComputedStyle(el).animationName), "none");
      assert.equal(await panel.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(34, 31, 28)");
      const small = await panel.locator("button").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 44).length);
      assert.equal(small, 0, "cibles de 44 px");
      await panel.getByRole("button", { name: "Fermer le détail" }).click();
      assert.ok((await overflow()) <= 1);
    } finally {
      await ctx.close();
    }
  });

  it("première visite : les tâches n'attendent pas une lecture lente, les crédits arrivent ensuite", async () => {
    const { ctx, page } = await openHome({ quotasDelayMs: 6_000 });
    try {
      await row(page, "Poser la crédence").waitFor({ timeout: 5_000 });
      await page.locator(".v2h__side").getByText("Lecture des crédits, dépenses et routines…").waitFor({ timeout: 1_000 });
      await page.getByRole("meter", { name: /^Claude/ }).waitFor({ timeout: 15_000 });
    } finally {
      await ctx.close();
    }
  });

  it("échecs : source des tâches illisible, la tâche ouverte n'est pas dite terminée ; création refusée, la demande reste dans la barre", async () => {
    const { ctx, page } = await openHome();
    try {
      await row(page, "Poser la crédence").locator(".v2h-run__main").click();
      const panel = page.getByRole("dialog", { name: "Poser la crédence" });
      await panel.locator(".v2h-steps li").first().waitFor();
      await page.route(/\/api\/workflows\?limit=/, (route) => route.fulfill({ status: 500, json: { ok: false, error: "panne" } }));
      // Un workflow change côté serveur : l'événement fait relire les tâches, qui voient la panne.
      const stopped = await api(page, "POST", "/api/workflows/home-wf-devis/cancel");
      assert.deepEqual([stopped.ok, stopped.status], [true, "cancelled"]);
      await page.locator(".v2h-note", { hasText: /workflows/ }).waitFor({ timeout: 15_000 });
      assert.equal(await panel.getByText("Cette tâche n’est plus en cours.").count(), 0);
      await page.unroute(/\/api\/workflows\?limit=/);
      await panel.getByRole("button", { name: "Fermer le détail" }).click();

      await page.route("**/api/conversations", (route) =>
        route.request().method() === "POST" ? route.abort("connectionfailed") : route.fallback());
      const ask = page.getByRole("textbox", { name: "Nouvelle demande" });
      await ask.fill("Relancer M. Lefèvre");
      await ask.press("Enter");
      await page.waitForTimeout(1_000);
      assert.equal(await ask.inputValue(), "Relancer M. Lefèvre", "la demande n'est pas perdue");
      await page.unroute("**/api/conversations");
      // Refus HTTP (réponse JSON sans id) : même chose, rien n'est ouvert.
      await page.route("**/api/conversations", (route) =>
        route.request().method() === "POST" ? route.fulfill({ status: 500, json: { error: "panne" } }) : route.fallback());
      await ask.press("Enter");
      await page.waitForTimeout(1_000);
      assert.equal(await ask.inputValue(), "Relancer M. Lefèvre", "refus HTTP : la demande reste");
      await page.unroute("**/api/conversations");
      await page.locator(".v2-side").getByRole("button", { name: /^Nouvelle demande/ }).click();
      await page.locator(".bclaude__dock textarea").first().waitFor();
      await page.waitForTimeout(500);
      assert.equal(await page.locator(".bclaude__dock textarea").first().inputValue(), "", "aucun ancien brouillon injecté");
    } finally {
      await ctx.close();
    }
  });

  it("courses : une demande envoyée deux fois ne crée qu'une conversation ; une discussion ouverte avant la lecture des réglages n'est pas quittée", async () => {
    const { ctx, page } = await openHome();
    try {
      // Un brouillon déjà vide serait réutilisé sans requête de création.
      await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
      await page.locator(".bclaude__conv").filter({ hasText: "Atelier" }).first().click();
      await page.getByText("Demande précédente de la fixture", { exact: true }).waitFor();
      await page.locator(".v2-side").getByRole("button", { name: /^Accueil/ }).click();
      let posts = 0;
      const gate = Promise.withResolvers();
      await page.route("**/api/conversations", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        posts += 1;
        await gate.promise;
        return route.fallback();
      });
      const ask = page.getByRole("textbox", { name: "Nouvelle demande" });
      await ask.fill("Commander le chêne");
      const started = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/conversations" && req.method() === "POST");
      try {
        await page.keyboard.press("Enter");
        await started;
        // Deuxième frappe physique pendant la requête ; le champ peut déjà être désactivé.
        await page.keyboard.press("Enter");
      } finally {
        gate.resolve();
      }
      await page.locator(".bclaude__dock textarea").first().waitFor();
      assert.equal(posts, 1, "une seule création");
    } finally {
      await ctx.close();
    }
    const slow = await harness.newPage({
      beforeGoto: (p) => p.route("**/api/settings/features", async (route) => {
        if (route.request().method() === "GET") await new Promise((resolve) => setTimeout(resolve, 4_000));
        return route.fallback();
      }),
      readySelector: ".bclaude__conv",
    });
    try {
      await slow.page.locator(".bclaude__conv", { hasText: "Atelier" }).click();
      await slow.page.waitForSelector(".bclaude--v2 .v2-tbar");
      await slow.page.waitForTimeout(500);
      assert.equal(await slow.page.locator(".v2h").count(), 0, "pas renvoyé sur l'accueil");
      assert.equal(await slow.page.locator(".v2-tbar__h").textContent(), "Atelier");
    } finally {
      await slow.ctx.close();
    }
  });

  it("interface actuelle forcée (?ui=legacy), réglage allumé : on reste sur les discussions", async () => {
    const { ctx, page } = await harness.newPage({ path: "/?ui=legacy", readySelector: ".cc-shell" });
    try {
      await page.waitForFunction(async () => (await (await fetch("/api/settings/features")).json()).features
        .some((f) => f.key === "ui.v2.enabled" && f.enabled));
      await page.waitForTimeout(1_000);
      assert.equal(await page.locator('.cc-navdock__item[aria-current="page"]').getAttribute("aria-label"), "Chats");
    } finally {
      await ctx.close();
    }
  });

  it("réglage éteint : retour à l'interface actuelle, aucun tableau de bord", async () => {
    const { ctx, page } = await openHome();
    try {
      const r = await api(page, "POST", "/api/settings/features", { key: "ui.v2.enabled", value: false });
      assert.equal(r.ok, true, JSON.stringify(r));
      v2On = false;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator(".bclaude__top").waitFor();
      await page.getByRole("button", { name: "Nouvelle conversation", exact: true }).waitFor();
      assert.equal(await page.locator(".v2h, .bclaude--v2").count(), 0);
    } finally {
      await ctx.close();
    }
  });
});
