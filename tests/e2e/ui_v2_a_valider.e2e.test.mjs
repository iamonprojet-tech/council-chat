// Interface v2, écran « À valider » contre le vrai serveur de labo : liste,
// compteurs et onglets ; détail de chaque type sans ligne inventée ; réponse
// réelle à une question, refus réel d'un workflow ; plan, run agentique (lecture
// seule) et courtier simulés (leur semis réel exige des confirmations signées ou une
// gate éteinte) avec corps de décision vérifiés ; fiche serveur obligatoire avant
// d'approuver (réelle pour le run agentique, simulée pour le plan) ; 390 px sans
// débordement ; réglage éteint, rien ne change.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { hashSteps } from "../../src/server/workflows/proposal.ts";
import { startHarness } from "./harness.mjs";

let harness;
let suiteStart = 0;

before(async () => {
  harness = await startHarness({ v3: false, port: 8896, fixtureConnector: true });
  seed();
  suiteStart = Date.now();
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

/** Le labo plafonne à 240 requêtes par minute et par session (fenêtre fixe). */
async function freshRateWindow() {
  const wait = suiteStart + 62_000 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  suiteStart = Date.now();
}

const MIN = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const ahead = (ms) => new Date(Date.now() + ms).toISOString();
const OPTIONS = ["Chaleureux et bref", "Factuel, avec les dates du chantier", "Ne pas répondre publiquement"];
const STEPS = [
  { step: 0, tool_id: "gmail.archive", args: { label: "newsletters", count: 14 }, depends_on: [] },
  { step: 1, tool_id: "gmail.label", args: { label: "Archives/Newsletters" }, depends_on: [0] },
];

function seed() {
  const db = new DatabaseSync(harness.dbPath);
  try {
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
      .run("va-conv", "Avis Google de septembre", "direct", ago(90 * MIN), ago(90 * MIN));
    const approval = db.prepare("INSERT INTO approvals(id,kind,ref_id,subject,payload_json,status,created_at) VALUES(?,?,?,?,?,?,?)");
    const question = (id, text, options, at) => approval.run(id, "question", "va-conv", text,
      JSON.stringify({ conversation_id: "va-conv", question: text, options }), "pending", at);
    question("va-q-ton", "Pour la réponse à l’avis 2 étoiles de Julien P., quel ton préférez-vous ?", OPTIONS, ago(60 * MIN));
    question("va-q-libre", "Quel jour pour la pose chez M. Garnier ?", [], ago(5 * MIN));
    approval.run("va-deploy", "deploy", "job-va", "Publier la note de version 3.14", "{}", "pending", ago(30 * MIN));
    const dag = STEPS.map((s, i) => ({ index: s.step, tool_id: s.tool_id, args: s.args, depends_on: s.depends_on,
      description: ["Archiver les 14 newsletters reçues ce matin", "Les ranger sous Archives/Newsletters"][i] }));
    db.prepare(`INSERT INTO workflows
      (id,user_id,title,goal,dag_json,status,current_step,test_mode,cost_usd,created_at,payload_sha256,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run("va-wf", "bibi", "Archiver 14 newsletters du matin", "Déplacer 14 newsletters de la boîte de réception vers les archives",
        JSON.stringify(dag), "pending_approval", 0, 1, 0, ago(50 * MIN), hashSteps(STEPS), ahead(6 * 60 * MIN));
    db.prepare(`INSERT INTO agentic_runs(id,user_id,conversation_id,goal,model,status,confirm_id,pending_tool_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run("va-run", "bibi", "va-conv", "Relancer M. Lefèvre pour la facture F-2026-118", "claude", "needs_confirm",
        "va-confirm", "gmail.send", ago(14 * MIN), ago(12 * MIN));
    db.prepare(`INSERT INTO engine_runs(id,conversation_id,project_id,goal,status,phase,access_mode,confirm_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run("va-mission", "va-conv", null, "Mettre à jour 7 dépendances mineures", "awaiting_plan_approval", "plan", "WRITE", "va-plan-cf", ago(130 * MIN), ago(120 * MIN));
    // Confirmations encore décidables : sans elles, /api/day ne compte ni le run ni le plan.
    const confirm = db.prepare(`INSERT INTO tools_pending_confirm(id,user_id,tool_id,args_json,risk_level,reason,status,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    confirm.run("va-confirm", "bibi", "gmail.send", "{}", "high", "Envoi d’un e-mail", "pending", ago(12 * MIN), ahead(6 * 60 * MIN));
    confirm.run("va-plan-cf", "bibi", "engine.plan", "{}", "high", "Plan", "pending", ago(120 * MIN), ahead(6 * 60 * MIN));
  } finally {
    db.close();
  }
}

function json(route, body, status = 200) {
  // Une page déjà fermée ne reçoit plus de réponse : pas de rejet orphelin.
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => undefined);
}

const PLAN = "1. Lire package.json et le journal des versions\n2. Monter les 7 dépendances mineures, une par commit\n3. Lancer la suite de tests";
const missionRun = (confirm) => ({
  id: "va-mission", conversation_id: "va-conv", project_id: "p-fact", project_name: "facturation-api", goal: "Mettre à jour 7 dépendances mineures",
  status: "awaiting_plan_approval", phase: "plan", access_mode: "WRITE", confirm_id: confirm, plan_preview: PLAN, planned_by_council: true,
  legacy_plan_upgrade_available: false, created_at: ago(130 * MIN),
});
const FICHE_LABELS = ["Ce qui va se passer", "Cible", "Coût", "Réversible", "Préparé par", "Aperçu"];
const missionFiche = (confirm) => ({ ok: true, fiche: { type: "engine_plan", id: "va-mission", confirm_id: confirm,
  quoi: { valeur: "Exécuter le plan de la mission, avec écriture autorisée" }, cible: { valeur: "Projet facturation-api" }, cout: { valeur: null },
  reversible: { valeur: null }, prepare_par: { valeur: "Le conseil" }, apercu: { valeur: PLAN } } });
const BROKER_TEXT = "Le cache n’expire jamais : un changement de taux au 1er janvier ne serait pris en compte qu’au redémarrage.";
const brokerEffect = (version = 3) => ({
  id: "va-fx", kind: "github_pr_comment", status: "proposee", status_reason: null, simulation: false, created_at: ago(8 * MIN), expires_at: ahead(12 * 60 * MIN),
  render_version: version, envelope_hash: "f00dfeed".repeat(8), compte: "lea-fontaine", empreinte: "F00D-FEED", revalidation: "compatible",
  apercu: {
    quoi: "Commenter la PR #412 du dépôt vallaud/facturation-api", depot: "vallaud/facturation-api", visibilite: "private", public: false,
    notifies: ["auteur de la PR", "abonnés de la PR", "@mbertin"], combien: `1 commentaire, ${[...BROKER_TEXT].length} caractères`,
    reversible: "Oui, supprimable ; les notifications déjà envoyées restent", cout: "0 €", texte: BROKER_TEXT,
    alertes: [{ level: "alerte", code: "mention", detail: "@mbertin" }],
  },
});

async function mockBrokerSetting(page, enabled) {
  await page.route("**/api/settings", async (route) => {
    const settings = await route.fetch().then(r => r.json()).catch(() => null);
    if (settings) return json(route, { ...settings, brokerEnabled: enabled });
  });
}

/**
 * Sources simulées : plan de mission (confirmation réémise au premier clic),
 * run agentique et sa confirmation d'outil, courtier allumé. Les corps reçus
 * sont rangés dans `sent` pour vérification.
 */
async function mockSources(page, sent, opts = {}) {
  // Le réglage du courtier correspond aux réponses du scénario simulé.
  await mockBrokerSetting(page, !opts.brokerOff);
  let missionConfirm = "k1";
  await page.route(/\/api\/(day$|day\/fiche\/(engine_plan|agentic_run)|workflows\?|workflows\/va-wf-(pause|fail)|engine\/runs\/va-mission|agentic\/runs\/va-run|tools\/pending|broker\/effects)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.method() === "POST" ? req.postDataJSON() : null;
    if (path === "/api/day") {
      // Décisions simulées : la demande quitte aussi la journée, comme sur le vrai serveur.
      // Page fermée pendant la relecture (rafraîchissement périodique) : rien à répondre.
      const day = await route.fetch().then((r) => r.json()).catch(() => null);
      if (!day) return undefined;
      // Le vrai /api/day liste un workflow en pause sur une étape et, gate allumée, les effets du courtier.
      const broker = opts.brokerOff || sent.brokerGone ? []
        : [{ id: "broker:va-fx", title: "Action externe", status: "proposee", at: ago(8 * MIN), target: { nav: "inbox" } }];
      const items = [...(opts.extraDay ?? []), ...broker, ...day.to_validate.items].filter((i) => !sent.gone.includes(i.id))
        .map((i) => (i.id === "workflow:va-wf-pause" && sent.workflow.length === 1 ? { ...i, status: "paused", target: { nav: "inbox" } } : i))
        .sort((x, y) => y.at.localeCompare(x.at));
      const extra = items.length - day.to_validate.items.length;
      return json(route, { ...day, to_validate: { ...day.to_validate, items, total: day.to_validate.total + extra, ready: day.to_validate.ready + extra } });
    }
    // Le workflow en pause apparaît dans GET /api/workflows, comme sur le vrai serveur.
    if (path === "/api/workflows") {
      const list = await route.fetch().then((r) => r.json()).catch(() => null);
      if (!list) return undefined;
      const paused = sent.workflow.length === 1
        ? [{ id: "va-wf-pause", status: "paused", confirm_id: "wf-cf", title: "Classer les factures d’octobre", created_at: ago(20 * MIN) }] : [];
      return json(route, { ...list, workflows: [...paused, ...list.workflows] });
    }
    // Workflow dont l'accord s'arrête aussitôt sur une étape à confirmer (202 needs_human).
    if (path === "/api/workflows/va-wf-pause") {
      const paused = sent.workflow.length > 0;
      return json(route, { ok: true,
        steps: paused ? [{ step_index: 1, tool_id: "fs.write", args: { path: "factures/octobre.csv" }, status: "pending" }] : [],
        workflow: { id: "va-wf-pause", title: "Classer les factures d’octobre", goal: "Ranger 9 factures", status: paused ? "paused" : "pending_approval",
          confirm_id: paused ? "wf-cf" : null, current_step: 1, cost_usd: 0, created_at: ago(20 * MIN), expires_at: null, payload_sha256: "h",
          dag: [{ index: 1, tool_id: "fs.write", description: "Écrire le classement" }] } });
    }
    if (path === "/api/workflows/va-wf-fail") {
      return json(route, { ok: true, steps: [], workflow: { id: "va-wf-fail", title: "Envoyer le relevé", goal: "Relevé de septembre", status: sent.failed ? "failed" : "pending_approval",
        confirm_id: null, current_step: 0, cost_usd: 0, created_at: ago(25 * MIN), expires_at: null, payload_sha256: "h2", dag: [{ index: 1, tool_id: "mail.send", description: "Envoyer" }] } });
    }
    if (path === "/api/workflows/va-wf-fail/approve") {
      sent.failed = true;
      return json(route, { ok: false, error: "outil mail.send introuvable", workflow: { id: "va-wf-fail", status: "failed" } }, 400);
    }
    if (path === "/api/workflows/va-wf-pause/approve") {
      sent.workflow.push(body);
      if (sent.workflow.length > 1) {
        sent.gone.push("workflow:va-wf-pause");
        return json(route, { ok: true, workflow: { id: "va-wf-pause", status: "done" } });
      }
      return json(route, { ok: false, needs_human: true, workflow: { id: "va-wf-pause", status: "paused" } }, 202);
    }
    if (path === "/api/engine/runs/va-mission") return json(route, { ok: true, run: missionRun(missionConfirm) });
    // Fiche du plan simulé, liée à la confirmation courante ; en panne, l'approbation reste bloquée.
    // Fiche du run agentique simulée seulement dans le scénario d'accord : arguments signés montrés.
    if (decodeURIComponent(path) === "/api/day/fiche/agentic_run:va-run") {
      if (!opts.agenticFiche) return route.fallback();
      const subject = sent.agentic.length > 0 ? "Facture F-2026-118, seconde relance" : "Facture F-2026-118, relance";
      const v = (valeur) => ({ valeur });
      return json(route, { ok: true, fiche: { type: "agentic_run", id: "va-run", confirm_id: "va-confirm", quoi: v("Appeler l’outil gmail.send, puis reprendre le run"),
        cible: v(null), cout: v("0,002 $"), reversible: v(null), prepare_par: v("claude"),
        apercu: v(JSON.stringify({ to: "b.lefevre@orange.fr", subject }, null, 2)) } });
    }
    if (decodeURIComponent(path) === "/api/day/fiche/engine_plan:va-mission") {
      return opts.ficheDown ? json(route, { ok: false, error: "panne" }, 500) : json(route, missionFiche(missionConfirm));
    }
    if (path === "/api/engine/runs/va-mission/approve-plan") {
      sent.plan.push(body);
      if (missionConfirm === "k1") {
        missionConfirm = "k2";
        return json(route, { ok: false, code: "PLAN_CONFIRM_REISSUED", requires_reapproval: true, run: missionRun("k2"),
          error: "La demande d'approbation avait expiré. Le même plan a été réémis sans nouvel appel IA — vérifie-le puis approuve de nouveau." }, 409);
      }
      sent.gone.push("engine_plan:va-mission");
      return json(route, { ok: true, decision: body.decision });
    }
    // Premier accord : l'action a changé entre-temps (409), le second porte l'empreinte relue.
    if (path === "/api/agentic/runs/va-run/approve") {
      sent.agentic.push(body);
      if (sent.agentic.length === 1) return json(route, { ok: false, code: "ACTION_CHANGED", error: "L'action a changé depuis son affichage : relisez-la avant de décider." }, 409);
      sent.gone.push("agentic_run:va-run");
      return json(route, { ok: true, status: "done", run_id: "va-run", decision: body.decision });
    }
    if (path === "/api/agentic/runs/va-run") {
      return json(route, { ok: true, events: [], run: { id: "va-run", conversation_id: "va-conv", goal: "Relancer M. Lefèvre pour la facture F-2026-118",
        model: "claude", status: "needs_confirm", pending_tool_id: "gmail.send", confirm_id: "va-confirm", created_at: ago(14 * MIN) } });
    }
    if (path === "/api/tools/pending") {
      // L'étape du workflow en pause a sa confirmation vivante tant qu'elle n'est pas décidée.
      // Arguments signés (résolus par l'exécuteur), distincts du DAG brut : ce sont eux qui s'affichent.
      if (sent.workflow.length === 1) {
        return json(route, { ok: true, pending: [{ id: "wf-cf", tool_id: "fs.write", status: "pending", expires_at: ahead(10 * MIN), action_sha256: "c".repeat(64),
          args_json: JSON.stringify({ path: "factures/octobre.csv", content: "9 factures classées" }) }] });
      }
      if (sent.agenticExpired) return json(route, { ok: true, pending: [] });
      return json(route, { ok: true, pending: [{ id: "va-confirm", tool_id: "gmail.send", risk_level: "high", reason: "Envoi d’un e-mail à l’extérieur",
        estimated_cost: "0,002 $", expires_at: ahead(50 * MIN), status: "pending", action_sha256: (sent.agentic.length > 0 ? "b" : "a").repeat(64),
        args_json: JSON.stringify({ to: "b.lefevre@orange.fr", subject: sent.agentic.length > 0 ? "Facture F-2026-118, seconde relance" : "Facture F-2026-118, relance" }) }] });
    }
    if (opts.brokerOff) return json(route, { ok: false, error: "introuvable" }, 404);
    if (path === "/api/broker/effects") {
      return json(route, { ok: true, csrf: "c".repeat(64), effects: sent.brokerGone ? [] : [{ id: "va-fx", kind: "github_pr_comment", status: "proposee",
        simulation: false, created_at: ago(8 * MIN), expires_at: ahead(12 * 60 * MIN), quoi: "Commenter la PR #412 du dépôt vallaud/facturation-api" }] });
    }
    // Après le conflit, l'aperçu relu porte une nouvelle version de rendu.
    if (path === "/api/broker/effects/va-fx") return json(route, { ok: true, csrf: "c".repeat(64), effect: brokerEffect(sent.broker.length > 0 ? 4 : 3) });
    if (path === "/api/broker/effects/va-fx/edit") {
      sent.edit.push(body);
      return json(route, { ok: true, effect_id: "va-fx", status: "proposee" });
    }
    if (path === "/api/broker/effects/va-fx/decision") {
      sent.broker.push(body);
      if (sent.broker.length === 1) return json(route, { ok: false, error: "conflit", message: "La proposition a changé, relisez-la." }, 409);
      sent.brokerGone = true;
      return json(route, { ok: true, status: "approuvee" });
    }
    return route.fallback();
  });
}

const newSent = () => ({ plan: [], broker: [], edit: [], workflow: [], agentic: [], brokerGone: false, gone: [] });

async function api(page, method, url, body) {
  return page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, { method: m, credentials: "same-origin", headers: b ? { "content-type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined });
    return r.json();
  }, [method, url, body]);
}

let v2On = false;
async function openInbox(opts = {}) {
  const sent = newSent();
  const opened = await harness.newPage({ width: opts.width, height: opts.height, beforeGoto: (p) => mockSources(p, sent, opts) });
  if (!v2On) {
    const r = await api(opened.page, "POST", "/api/settings/features", { key: "ui.v2.enabled", value: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    v2On = true;
    await opened.page.reload({ waitUntil: "networkidle" });
  }
  const { page } = opened;
  await page.waitForSelector(".bclaude--v2 .v2-tbar");
  if (opts.width && opts.width < 900) await page.getByRole("button", { name: "Ouvrir le menu" }).click();
  await page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
  await page.locator(".v2av-row").first().waitFor();
  return { ...opened, sent };
}

const row = (page, title) => page.locator(".v2av-row", { hasText: title });
const factLabels = (page) => page.locator(".v2av-facts dt").allInnerTexts();
const primary = (page) => page.locator(".v2av-go");

describe("interface v2, À valider", () => {
  it("réglage éteint : interface actuelle intacte, aucun élément de l'écran v2", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const off = await api(page, "POST", "/api/settings/features", { key: "ui.v2.enabled", value: false });
      assert.equal(off.ok, true);
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(await page.locator(".bclaude--v2, .v2av, .v2-tbar__slot").count(), 0);
      await page.getByRole("button", { name: "Discussions", exact: true }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("liste, compteurs, onglets ; détail de chaque type sans ligne inventée", async () => {
    const { ctx, page } = await openInbox();
    try {
      const sub = await page.locator(".v2-tbar__sub").textContent();
      assert.match(sub, /^7 demandes, la plus ancienne il y a 2 h$/, "même total que l'onglet Tout et le badge, courtier compris");
      await page.getByRole("heading", { name: "À valider", level: 1 }).waitFor({ state: "attached" });
      const tabs = page.locator(".v2-tbar .v2av-seg");
      assert.deepEqual(await tabs.getByRole("tab").allTextContents(), ["Tout 7", "Actions 5", "Questions 2"]);
      assert.deepEqual(await page.locator(".v2av-row b").allTextContents(), [
        "Quel jour pour la pose chez M. Garnier ?", "Commenter la PR #412 du dépôt vallaud/facturation-api",
        "Relancer M. Lefèvre pour la facture F-2026-118", "Publier la note de version 3.14", "Archiver 14 newsletters du matin",
        "Pour la réponse à l’avis 2 étoiles de Julien P., quel ton préférez-vous ?", "Mettre à jour 7 dépendances mineures",
      ]);
      // Premier élément choisi d'office, teinté terracotta.
      assert.equal(await page.locator(".v2av-row").first().getAttribute("aria-current"), "true");
      assert.equal(await page.locator(".v2av-row").first().evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(244, 228, 218)");

      await tabs.getByRole("tab", { name: "Questions 2" }).click();
      assert.equal(await page.locator(".v2av-row").count(), 2);
      assert.equal(await row(page, "quel ton").locator(".v2av-row__sum").textContent(), "Question, 3 réponses proposées");
      await tabs.getByRole("tab", { name: "Actions 5" }).click();
      assert.equal(await page.locator(".v2av-row").count(), 5);
      assert.equal(await row(page, "dépendances").locator(".v2av-kind").textContent(), "Plan");
      await tabs.getByRole("tab", { name: "Tout 7" }).click();

      // Question : ni tableau ni « Refuser » (aucune route), les options et la réponse libre.
      await row(page, "quel ton").click();
      await page.locator(".v2av-crumb", { hasText: "posée il y a 1 h" }).waitFor();
      assert.equal(await page.locator(".v2av-facts").count(), 0);
      assert.deepEqual(await page.getByRole("group", { name: "Réponses proposées" }).getByRole("button").allTextContents(), OPTIONS);
      assert.equal(await page.locator(".v2av-deny").count(), 0);
      assert.equal(await primary(page).isDisabled(), true, "rien à envoyer tant que la réponse est vide");

      // Workflow : but, étapes, coût réel libellé comme tel ; ni destinataire ni réversibilité inventés.
      await row(page, "newsletters").click();
      await page.locator(".v2av-steps li").first().waitFor();
      assert.deepEqual(await factLabels(page), ["Ce qui va se passer", "Coût"]);
      assert.match(await page.locator(".v2av-facts").textContent(), /0,00 \$ dépensés jusqu’ici/);
      assert.equal(await page.locator(".v2av-steps li").count(), 2);
      // Les arguments exacts de chaque étape, pas seulement la description de l'IA.
      assert.match(await page.locator(".v2av-steps__args").first().textContent(), /"count": 14/);
      assert.match(await page.locator(".v2av-decide__note").textContent(), /^Valable jusqu’au /);

      // Run agentique : fiche du vrai serveur. Sans confirmation signée en base, seuls l'outil
      // et l'IA s'établissent ; les arguments de la liste simulée ne sont pas repris.
      await row(page, "Lefèvre").click();
      await page.locator(".v2av-facts dd", { hasText: "Appeler l’outil gmail.send" }).waitFor();
      assert.deepEqual(await factLabels(page), FICHE_LABELS);
      assert.deepEqual(await page.locator(".v2av-facts dd").allInnerTexts(),
        ["Appeler l’outil gmail.send, puis reprendre le run", "inconnu", "inconnu", "inconnu", "claude", "inconnu"]);
      assert.match(await page.locator(".v2av-crumb").textContent(), /demandé par claude il y a 1[23] min/);
      assert.equal(await page.locator(".v2av-crumb .v2-av").getAttribute("title"), "Claude");
      assert.equal(await page.locator(".v2av-box__head .v2av-mono").textContent(), "gmail.send");
      // Confirmation en attente avec son empreinte, mais arguments inconnus de la fiche : Approuver bloqué, Refuser possible.
      assert.equal(await primary(page).textContent(), "Approuver");
      assert.equal(await primary(page).isDisabled(), true);
      assert.equal(await page.locator(".v2av-deny").count(), 1);
      assert.equal(await page.locator(".v2av-decide__note").textContent(), "Arguments de l’appel illisibles : approbation impossible ici");

      // Approbation Telegram : lecture seule.
      await row(page, "note de version").click();
      await page.locator(".v2av-decide__note", { hasText: "Se décide sur Telegram" }).waitFor();
      assert.equal(await page.locator(".v2av-facts, .v2av-go, .v2av-deny, .v2av-self").count(), 0);

      // Courtier : les rubriques de son aperçu (spec 025 §7.1), jamais « Préparé par ».
      await row(page, "PR #412").click();
      await page.locator(".v2av-box__body", { hasText: "Le cache n’expire jamais" }).waitFor();
      assert.deepEqual(await factLabels(page), ["Ce qui va se passer", "Destinataire", "Concerné", "Réversible", "Coût", "Compte", "Empreinte"]);
      assert.equal(await page.locator(".v2av-rev").textContent(), "Oui, supprimable");
      assert.equal(await page.locator(".v2av-alerts li").textContent(), "@mbertin");
      assert.equal(await page.locator(".v2av-open, .v2av-self").count(), 0, "aucune source à ouvrir, rien à prendre en charge");
    } finally {
      await ctx.close();
    }
  });

  it("réponse réelle à une question, refus réel d'un workflow, compteur suivi", async () => {
    const { ctx, page } = await openInbox();
    try {
      const count = page.locator(".v2-side .v2-count");
      assert.equal(await count.textContent(), "7");
      await row(page, "quel ton").click();
      await page.getByRole("button", { name: OPTIONS[1], exact: true }).click();
      assert.equal(await page.getByLabel("Votre réponse", { exact: true }).inputValue(), OPTIONS[1]);
      await primary(page).click();
      await row(page, "quel ton").waitFor({ state: "detached" });
      await page.locator(".v2-side .v2-count", { hasText: "6" }).waitFor();
      // L'élément suivant prend sa place.
      assert.equal(await page.locator(".v2av-row[aria-current]").locator("b").textContent(), "Mettre à jour 7 dépendances mineures");
      const answered = await api(page, "GET", "/api/questions?status=answered");
      assert.deepEqual(answered.questions.map((q) => [q.id, q.answer]), [["va-q-ton", OPTIONS[1]]]);

      await row(page, "newsletters").click();
      await page.locator(".v2av-steps").waitFor();
      await page.locator(".v2av-deny").click();
      await row(page, "newsletters").waitFor({ state: "detached" });
      await page.locator(".v2-side .v2-count", { hasText: "5" }).waitFor();
      const wf = await api(page, "GET", "/api/workflows/va-wf");
      assert.equal(wf.workflow.status, "cancelled");
    } finally {
      await ctx.close();
    }
  });

  it("plan (simulé) : confirmation réémise puis approuvée ; courtier : corps vérifiés", async () => {
    await freshRateWindow();
    const { ctx, page, sent } = await openInbox();
    try {
      await row(page, "dépendances").click();
      await page.locator(".v2av-apercu").waitFor();
      assert.equal(await page.locator(".v2av-apercu").textContent(), PLAN);
      assert.match(await page.locator(".v2av-crumb").textContent(), /^Mission, facturation-api\/plan préparé par le conseil il y a 2 h$/);
      assert.deepEqual(await factLabels(page), FICHE_LABELS);
      assert.deepEqual((await page.locator(".v2av-facts dd").allInnerTexts()).slice(0, 5),
        ["Exécuter le plan de la mission, avec écriture autorisée", "Projet facturation-api", "inconnu", "inconnu", "Le conseil"]);
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "réémis sans nouvel appel IA" }).waitFor();
      assert.equal(await row(page, "dépendances").count(), 1, "rien n'est retiré tant que le plan n'est pas approuvé");
      await primary(page).click();
      await row(page, "dépendances").waitFor({ state: "detached" });
      assert.deepEqual(sent.plan, [{ decision: "approved", confirm_id: "k1" }, { decision: "approved", confirm_id: "k2" }]);

      await row(page, "PR #412").click();
      await page.locator(".v2av-box__body").waitFor();
      await page.locator(".v2av-edit").click();
      const box = page.getByLabel("Texte modifié");
      assert.equal(await box.inputValue(), BROKER_TEXT);
      assert.equal(await primary(page).count(), 0, "pas d'approbation pendant l'édition");
      await box.fill("Le cache doit expirer au changement de taux.");
      await page.locator(".v2av-edit", { hasText: "Proposer ce texte" }).click();
      await page.locator(".v2av-box__body").waitFor();
      assert.deepEqual(sent.edit, [{ body: "Le cache doit expirer au changement de taux.", csrf: "c".repeat(64) }]);
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "La proposition a changé, relisez-la." }).waitFor();
      await primary(page).click();
      await row(page, "PR #412").waitFor({ state: "detached" });
      const decision = { decision: "approved", shown_envelope_hash: "f00dfeed".repeat(8), render_version: 3, csrf: "c".repeat(64) };
      assert.deepEqual(sent.broker, [decision, { ...decision, render_version: 4 }], "le second clic porte l'aperçu relu");
    } finally {
      await ctx.close();
    }
  });

  it("run agentique : accord lié à l'action affichée, relue après un refus 409 ou une expiration", async () => {
    const { ctx, page, sent } = await openInbox({ agenticFiche: true });
    try {
      await row(page, "Lefèvre").click();
      await page.locator(".v2av-facts dd", { hasText: "b.lefevre@orange.fr" }).waitFor();
      // Confirmation sortie de la liste du serveur pendant l'affichage : détail relu, plus de boutons.
      sent.agenticExpired = true;
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.locator(".v2av-alert", { hasText: "n’est plus en attente" }).waitFor();
      assert.equal(await page.locator(".v2av-go, .v2av-deny").count(), 0);
      assert.equal(await page.locator(".v2av-decide__note").textContent(), "Se décide dans Runs agentiques");
      delete sent.agenticExpired;
      await row(page, "PR #412").click();
      await page.locator(".v2av-box__body").waitFor();
      await row(page, "Lefèvre").click();
      await page.locator(".v2av-facts dd", { hasText: "b.lefevre@orange.fr" }).waitFor();
      assert.equal(await primary(page).isDisabled(), false, "fiche de la confirmation affichée, arguments montrés");
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "L’action a changé ou a expiré : relisez-la avant de décider." }).waitFor();
      // Relue : la nouvelle action est affichée, le run reste à décider.
      await page.locator(".v2av-facts dd", { hasText: "seconde relance" }).waitFor();
      assert.equal(await row(page, "Lefèvre").count(), 1);
      await primary(page).click();
      await row(page, "Lefèvre").waitFor({ state: "detached" });
      assert.deepEqual(sent.agentic, [
        { decision: "approved", confirm_id: "va-confirm", action_sha256: "a".repeat(64) },
        { decision: "approved", confirm_id: "va-confirm", action_sha256: "b".repeat(64) },
      ]);
    } finally {
      await ctx.close();
    }
  });

  it("« Ouvrir » ouvre la source sans décider ; courtier éteint, rien de lui ; workflow arrêté sur une étape ; fiche en panne, plan non approuvable", async () => {
    const extraDay = [{ id: "workflow:va-wf-pause", title: "Classer les factures d’octobre", status: "pending_approval", at: ago(20 * MIN), target: { nav: "proposals" } },
      { id: "workflow:va-wf-fail", title: "Envoyer le relevé", status: "pending_approval", at: ago(25 * MIN), target: { nav: "proposals" } }];
    const { ctx, page, sent } = await openInbox({ brokerOff: true, extraDay, ficheDown: true });
    try {
      assert.equal(await row(page, "PR #412").count(), 0);
      // Accord consommé puis exécution en échec (400) : plus aucun bouton sur ce workflow.
      await row(page, "Envoyer le relevé").click();
      await page.locator(".v2av-steps").waitFor();
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "outil mail.send introuvable" }).waitFor();
      await page.locator(".v2av-decide__note", { hasText: "Ce workflow ne se décide plus ici" }).waitFor();
      assert.equal(await page.locator(".v2av-go, .v2av-deny").count(), 0);
      // Plus aucune source ne le liste (« failed ») : relecture faite, l'échec reste lisible.
      sent.gone.push("workflow:va-wf-fail");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForTimeout(800);
      await page.locator(".v2av-decide__err", { hasText: "outil mail.send introuvable" }).waitFor();
      assert.equal(await row(page, "Envoyer le relevé").count(), 1);
      delete sent.failed;
      await row(page, "factures d’octobre").click();
      await page.locator(".v2av-steps").waitFor();
      await primary(page).click();
      // Accord pris, arrêt sur une étape : elle s'affiche ici, exacte, et le workflow reste listé.
      await page.locator(".v2av-sec h3", { hasText: "L’étape à confirmer" }).waitFor();
      assert.match(await page.locator(".v2av-box > .v2av-code").textContent(), /"path": "factures\/octobre\.csv"/);
      assert.match(await page.locator(".v2av-box > .v2av-code").textContent(), /"content": "9 factures classées"/, "arguments signés, pas le DAG brut");
      assert.equal(await page.locator(".v2av-facts dd").first().innerText(), "Exécuter l’étape 1 : Écrire le classement\nPuis le workflow reprend");
      assert.equal(await primary(page).textContent(), "Approuver cette étape");
      await page.locator(".v2av-row", { hasText: "Workflow, étape à confirmer" }).waitFor();
      // Durable : après rechargement, l'étape est toujours là.
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
      await page.locator(".v2av-row", { hasText: "Workflow, étape à confirmer" }).click();
      await page.locator(".v2av-sec h3", { hasText: "L’étape à confirmer" }).waitFor();
      assert.equal(await page.locator(".v2av-open").count(), 0, "aucun autre écran ne traite cette étape");
      await primary(page).click();
      await row(page, "factures d’octobre").waitFor({ state: "detached" });
      assert.deepEqual(sent.workflow, [{ decision: "approved", payload_sha256: "h", confirm_id: "" }, { decision: "approved", confirm_id: "wf-cf", strict: true, action_sha256: "c".repeat(64) }]);
      sent.workflow.length = 0;
      // Fiche obligatoire : sans elle, le plan lisible reste non approuvable ; le refus reste possible.
      await row(page, "dépendances").click();
      await page.locator(".v2av-decide__note", { hasText: "Fiche indisponible : approbation impossible ici" }).waitFor();
      assert.equal(await primary(page).isDisabled(), true);
      assert.equal(await page.locator(".v2av-deny").isDisabled(), false);
      assert.equal(await page.locator(".v2av-facts").count(), 0);
      await row(page, "Quel jour").click();
      await page.locator(".v2av-open").click();
      await page.locator(".bclaude__conv--active", { hasText: "Avis Google de septembre" }).waitFor();
      assert.equal((await api(page, "GET", "/api/questions?status=pending")).questions.some((q) => q.id === "va-q-libre"), true);
      assert.deepEqual(sent, { ...newSent(), gone: ["workflow:va-wf-fail", "workflow:va-wf-pause"] });
    } finally {
      await ctx.close();
    }
  });

  it("mobile 390 px : liste puis détail, barre d'actions en bas, cibles de 44 px, aucun débordement", async () => {
    const { ctx, page } = await openInbox({ width: 390, height: 844 });
    try {
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.equal(await page.locator(".v2-tbar .v2av-seg").isVisible(), false);
      await page.locator(".v2av-seg--list").getByRole("tab", { name: "Tout 5" }).waitFor();
      assert.equal(await overflow(), 0);
      await row(page, "Quel jour").click();
      await page.locator(".v2av-back").waitFor();
      assert.equal(await page.locator(".v2av-list").isVisible(), false);
      await page.getByLabel("Votre réponse", { exact: true }).fill("Jeudi matin");
      assert.equal(await overflow(), 0);
      const bar = await page.locator(".v2av-decide").boundingBox();
      const body = await page.locator(".v2av-body").boundingBox();
      assert.ok(bar.y >= body.y + body.height - 1, "barre d'actions sous le contenu");
      for (const sel of [".v2av-go", ".v2av-open", ".v2av-back"]) {
        const b = await page.locator(sel).boundingBox();
        assert.ok(b.height >= 44, `${sel} : ${b.height} px`);
      }
      assert.equal(await page.locator(".v2av-open").innerText(), "Ouvrir");
      assert.equal(await page.locator(".v2av-self").count(), 0, "une question ne se prend pas en charge");
      await page.locator(".v2av-back").click();
      await page.locator(".v2av-list").waitFor();
      // Dernière question de l'onglet traitée : retour à la liste, pas un détail vide.
      await page.locator(".v2av-seg--list").getByRole("tab", { name: /^Questions/ }).click();
      await row(page, "Quel jour").click();
      await page.getByLabel("Votre réponse", { exact: true }).fill("Jeudi matin");
      await primary(page).click();
      await page.locator(".v2av-list").waitFor();
      await page.locator(".v2av-note", { hasText: "Aucune question en attente." }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("état vide : rien à valider, sans onglets fantômes ni détail", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: (p) => p.route(/\/api\/day$/, async (route) => {
        const day = await route.fetch().then((r) => r.json()).catch(() => null);
        if (!day) return undefined;
        return json(route, { ...day, to_validate: { items: [], total: 0, ready: 0, to_renew: 0 } });
      }),
    });
    try {
      await page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
      await page.locator(".v2av-empty", { hasText: "Rien à valider." }).waitFor();
      assert.equal(await page.locator(".v2-tbar__sub").textContent(), "Rien à valider");
      assert.deepEqual(await page.locator(".v2-tbar .v2av-seg").getByRole("tab").allTextContents(), ["Tout 0", "Actions 0", "Questions 0"]);
      assert.equal(await page.locator(".v2av-detail, .v2av-row").count(), 0);
      // Relecture en échec après une liste vide : l'erreur, pas « Rien à valider ».
      await page.route(/\/api\/day$/, (route) => route.fulfill({ status: 502, body: "passerelle" }));
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.locator(".v2av-alert", { hasText: "Impossible de charger les demandes" }).waitFor();
      assert.equal(await page.locator(".v2av-empty").count(), 0);
    } finally {
      await ctx.close();
    }
  });
  it("erreurs en clair : confirmation d'outil expirée, confirmation de plan périmée relue, texte refusé, journée injoignable", async () => {
    await freshRateWindow();
    const stale = [];
    const { ctx, page, sent } = await openInbox();
    try {
      await page.route(/\/api\/(tools\/pending|engine\/runs\/va-mission\/approve-plan|broker\/effects\/va-fx\/edit)$/, (route) => {
        const path = new URL(route.request().url()).pathname;
        // Confirmation d'outil expirée ou déjà traitée : plus listée.
        if (path === "/api/tools/pending") return json(route, { ok: true, pending: [] });
        if (path.endsWith("/edit")) return json(route, { ok: false, error: "texte_refuse" }, 422);
        stale.push(route.request().postDataJSON());
        return json(route, { ok: false, code: "PLAN_CONFIRM_STALE", error: "la confirmation affichée n'est plus la confirmation active — rafraîchis le plan" }, 409);
      });
      await row(page, "Lefèvre").click();
      await page.locator(".v2av-alert", { hasText: "n’est plus en attente" }).waitFor();

      await row(page, "dépendances").click();
      await page.locator(".v2av-apercu").waitFor();
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "rafraîchis le plan" }).waitFor();
      assert.equal(await page.locator(".v2av-apercu").count(), 1, "plan relu, toujours affiché");
      assert.equal(stale.length, 1);

      await row(page, "PR #412").click();
      await page.locator(".v2av-edit").click();
      await page.locator(".v2av-edit", { hasText: "Proposer ce texte" }).click();
      await page.locator(".v2av-decide__err", { hasText: "Ce texte est refusé par les règles du courtier." }).waitFor();

      // Réseau coupé : l'échec se lit, l'éditeur reste ouvert.
      await page.route(/\/api\/broker\/effects\/va-fx\/edit$/, (route) => route.abort());
      await page.locator(".v2av-edit", { hasText: "Proposer ce texte" }).click();
      await page.locator(".v2av-decide__err", { hasText: "Failed to fetch" }).waitFor();
      assert.equal(await page.getByLabel("Texte modifié").count(), 1);

      // Effet « à trancher » : « Refaire » seul ; refusé tant que l'ancienne tentative peut partir.
      await page.route(/\/api\/broker\/effects(\/va-fx(\/decision)?)?$/, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/broker/effects") {
          return json(route, { ok: true, csrf: "c".repeat(64), effects: [{ id: "va-fx", status: "a_trancher", simulation: false, created_at: ago(8 * MIN), quoi: "Commenter la PR #412 du dépôt vallaud/facturation-api" }] });
        }
        if (path === "/api/broker/effects/va-fx") return json(route, { ok: true, csrf: "c".repeat(64), effect: { ...brokerEffect(), status: "a_trancher" } });
        return json(route, { ok: false, error: "conflit", message: "La proposition a changé, relisez-la." }, 409);
      });
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await row(page, "note de version").click();
      await page.locator(".v2av-row", { hasText: "Action externe, à trancher" }).click();
      await page.locator(".v2av-decide__note", { hasText: "refaire peut créer un doublon" }).waitFor();
      assert.equal(await page.locator(".v2av-deny, .v2av-edit").count(), 0);
      assert.equal(await primary(page).textContent(), "Refaire");
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "Pas encore possible : l’envoi précédent peut encore partir." }).waitFor();

      // Une question arrive écran ouvert : elle apparaît au retour sur l'onglet.
      const db = new DatabaseSync(harness.dbPath);
      try {
        db.prepare("INSERT INTO approvals(id,kind,ref_id,subject,payload_json,status,created_at) VALUES(?,?,?,?,?,?,?)")
          .run("va-q-new", "question", "va-conv", "Faut-il prévenir M. Garnier du retard ?",
            JSON.stringify({ conversation_id: "va-conv", question: "Faut-il prévenir M. Garnier du retard ?", options: [] }), "pending", ago(0));
      } finally {
        db.close();
      }
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await row(page, "prévenir M. Garnier").waitFor();
    } finally {
      await ctx.close();
    }

    // Courtier en panne (pas le 404 de la gate) et questions illisibles : la liste se dit incomplète,
    // et une question dont le texte complet manque ne se répond pas ici. Confirmations d'outils en
    // panne : une erreur de lecture, pas une confirmation « expirée ».
    const partial = await harness.newPage({ beforeGoto: async (p) => {
      await mockBrokerSetting(p, true);
      // Courtier : 200 mais corps informe, une panne aussi.
      await p.route(/\/api\/broker\/effects$/, (route) => json(route, { ok: true }));
      // Réponse JSON valide mais informe (`null`) : seule la source des questions manque.
      await p.route(/\/api\/questions\?/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: "null" }));
      // Confirmations : 200 mais corps informe, une panne de lecture aussi.
      await p.route(/\/api\/tools\/pending$/, (route) => json(route, { ok: false, error: "boom" }));
    } });
    try {
      await partial.page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
      await partial.page.locator(".v2av-alert", { hasText: "Liste complète, mais détail indisponible pour l’instant : les actions externes du courtier, les workflows en pause, le détail des questions." }).waitFor();
      await row(partial.page, "prévenir M. Garnier").click();
      await partial.page.locator(".v2av-decide__note", { hasText: "Question illisible pour l’instant" }).waitFor();
      assert.equal(await partial.page.locator(".v2av-go").count(), 0);
      await row(partial.page, "Lefèvre").click();
      await partial.page.locator(".v2av-alert", { hasText: "Confirmations d’outils illisibles (HTTP 200)" }).waitFor();
      // Détail illisible : l'écran qui traite la demande reste ouvrable.
      assert.equal(await partial.page.locator(".v2av-open").count(), 1);
      assert.equal(await partial.page.locator(".v2av-go, .v2av-deny").count(), 0);
      assert.equal(await partial.page.getByText("expirée ou déjà traitée").count(), 0);
    } finally {
      await partial.ctx.close();
    }

    const down = await harness.newPage({ beforeGoto: (p) => p.route(/\/api\/day$/, (route) => route.fulfill({ status: 502, body: "passerelle" })) });
    try {
      await down.page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
      await down.page.locator(".v2av-alert", { hasText: "Impossible de charger les demandes : Réponse non-JSON du serveur (HTTP 502)" }).waitFor();
      assert.equal(await down.page.locator(".v2av-note").textContent(), "Chargement…");
    } finally {
      await down.ctx.close();
    }
  });

  it("« Je le fais moi-même » : confirmation, la demande quitte la file, puis « C'est fait »", async () => {
    // Quota de requêtes du labo partagé par la suite : demande semée avant l'ouverture, aucune relecture de plus.
    const db = new DatabaseSync(harness.dbPath);
    try {
      db.prepare(`INSERT INTO workflows (id,user_id,title,goal,dag_json,status,current_step,test_mode,cost_usd,created_at,payload_sha256,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run("va-wf-moi", "bibi", "Commander les fournitures de novembre", "Passer la commande chez le grossiste",
          JSON.stringify([{ index: 0, tool_id: "gmail.send", args: { to: "grossiste@exemple.fr" }, depends_on: [], description: "Envoyer le bon" }]),
          "pending_approval", 0, 1, 0, ago(MIN), hashSteps([{ step: 0, tool_id: "gmail.send", args: { to: "grossiste@exemple.fr" }, depends_on: [] }]), ahead(60 * MIN));
    } finally {
      db.close();
    }
    const { ctx, page } = await openInbox();
    try {
      await row(page, "fournitures").click();
      await page.locator(".v2av-steps").waitFor();
      const count = page.locator(".v2-side .v2-count");
      await count.filter({ hasText: /\d/ }).waitFor();
      const before = Number(await count.textContent());

      // Annuler la confirmation : rien n'est envoyé, la demande reste.
      await page.locator(".v2av-self").click();
      assert.equal(await page.locator(".v2av-take__ask").textContent(), "boby ne fera pas cette action. Vous la ferez vous-même.");
      assert.equal(await page.locator(".v2av-go, .v2av-deny").count(), 0, "aucune autre décision pendant la confirmation");
      await page.locator(".v2av-take__no").click();
      await page.locator(".v2av-self").waitFor();

      // Demande changée depuis son affichage (409) : message gardé, nouvelle tentative possible.
      const sent = [];
      await page.route(/\/api\/takeovers$/, (route) => {
        if (route.request().method() !== "POST") return route.continue();
        sent.push(route.request().postDataJSON());
        if (sent.length > 1) return route.continue();
        return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, error: "demande changée depuis son affichage : relisez-la" }) });
      });
      await page.locator(".v2av-self").click();
      await page.locator(".v2av-take__yes").click();
      await page.locator(".v2av-decide__err", { hasText: "demande changée depuis son affichage" }).waitFor();
      assert.deepEqual(sent[0], { item_key: "workflow:va-wf-moi", confirm_id: "" }, "proposition affichée : aucune confirmation");

      await page.locator(".v2av-self").click();
      await page.locator(".v2av-take__yes").click();
      await row(page, "fournitures").waitFor({ state: "detached" });
      assert.equal(sent.length, 2);
      await page.locator(".v2-side .v2-count", { hasText: String(before - 1) }).waitFor();
      const item = page.locator(".v2av-taken li", { hasText: "Commander les fournitures de novembre" });
      assert.match(await item.locator("span").textContent(), /^Workflow, pris en charge (à l'instant|il y a 1 min)$/);
      const wf = await api(page, "GET", "/api/workflows/va-wf-moi");
      assert.equal(wf.workflow.status, "cancelled", "boby ne la fera pas");
      const taken = await api(page, "GET", "/api/takeovers?status=taken");
      assert.deepEqual(taken.takeovers.map((t) => [t.item_key, t.status, t.done_at]), [["workflow:va-wf-moi", "taken", null]]);

      await item.getByRole("button", { name: "C’est fait" }).click();
      await page.locator(".v2av-taken").waitFor({ state: "detached" });
      const done = await api(page, "GET", "/api/takeovers?status=done");
      assert.deepEqual(done.takeovers.map((t) => [t.item_key, t.status]), [["workflow:va-wf-moi", "done"]]);
      assert.ok(done.takeovers[0].done_at, "date de fin enregistrée, aucun résultat");
    } finally {
      await ctx.close();
    }
  });
});
