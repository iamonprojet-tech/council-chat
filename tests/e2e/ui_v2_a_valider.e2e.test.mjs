// Interface v2, écran « À valider » contre le vrai serveur de labo : liste,
// compteurs et onglets ; détail de chaque type sans ligne inventée ; réponse
// réelle à une question, refus réel d'un workflow ; plan, run agentique et
// courtier simulés (leur semis réel exige des confirmations signées ou une
// gate éteinte) avec corps de décision vérifiés ; 390 px sans débordement ;
// réglage éteint, rien ne change.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { hashSteps } from "../../src/server/workflows/proposal.ts";
import { startHarness } from "./harness.mjs";

let harness;
let suiteStart = 0;

before(async () => {
  harness = await startHarness({ port: 8896, fixtureConnector: true });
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
    db.prepare(`INSERT INTO engine_runs(id,conversation_id,project_id,goal,status,phase,access_mode,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`)
      .run("va-mission", "va-conv", null, "Mettre à jour 7 dépendances mineures", "awaiting_plan_approval", "plan", "WRITE", ago(130 * MIN), ago(120 * MIN));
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

/**
 * Sources simulées : plan de mission (confirmation réémise au premier clic),
 * run agentique et sa confirmation d'outil, courtier allumé. Les corps reçus
 * sont rangés dans `sent` pour vérification.
 */
async function mockSources(page, sent, opts = {}) {
  let missionConfirm = "k1";
  await page.route(/\/api\/(day$|workflows\?|workflows\/va-wf-(pause|fail)|engine\/runs\/va-mission|agentic\/runs\/va-run|tools\/pending|broker\/effects)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.method() === "POST" ? req.postDataJSON() : null;
    if (path === "/api/day") {
      // Décisions simulées : la demande quitte aussi la journée, comme sur le vrai serveur.
      // Page fermée pendant la relecture (rafraîchissement périodique) : rien à répondre.
      const day = await route.fetch().then((r) => r.json()).catch(() => null);
      if (!day) return undefined;
      const items = [...(opts.extraDay ?? []), ...day.to_validate.items].filter((i) => !sent.gone.includes(i.id));
      return json(route, { ...day, to_validate: { items, total: day.to_validate.total + items.length - day.to_validate.items.length } });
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
      if (sent.workflow.length > 1) return json(route, { ok: true, workflow: { id: "va-wf-pause", status: "done" } });
      // Le vrai /api/day ne liste pas un workflow en pause.
      sent.gone.push("workflow:va-wf-pause");
      return json(route, { ok: false, needs_human: true, workflow: { id: "va-wf-pause", status: "paused" } }, 202);
    }
    if (path === "/api/engine/runs/va-mission") return json(route, { ok: true, run: missionRun(missionConfirm) });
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
    if (path === "/api/agentic/runs/va-run") {
      return json(route, { ok: true, events: [], run: { id: "va-run", conversation_id: "va-conv", goal: "Relancer M. Lefèvre pour la facture F-2026-118",
        model: "claude", status: "needs_confirm", pending_tool_id: "gmail.send", confirm_id: "va-confirm", created_at: ago(14 * MIN) } });
    }
    if (path === "/api/agentic/runs/va-run/approve") {
      sent.agentic.push(body);
      // Premier accord : le run repart puis s'arrête sur un second outil (re-pause, HTTP 200).
      if (sent.agentic.length === 1) return json(route, { ok: false, run_id: "va-run", decision: body.decision, status: "needs_confirm" });
      sent.gone.push("agentic_run:va-run");
      return json(route, { ok: true, run_id: "va-run", decision: body.decision, status: "done" });
    }
    if (path === "/api/tools/pending") {
      if (sent.agentic.length === 1) {
        return json(route, { ok: true, pending: [{ id: "va-confirm", tool_id: "gmail.label", risk_level: "low", reason: "Classer l’e-mail envoyé",
          estimated_cost: null, expires_at: ahead(50 * MIN), status: "pending", args_json: JSON.stringify({ label: "Relances" }) }] });
      }
      return json(route, { ok: true, pending: [{ id: "va-confirm", tool_id: "gmail.send", risk_level: "high", reason: "Envoi d’un e-mail à l’extérieur",
        estimated_cost: "0,002 $", expires_at: ahead(50 * MIN), status: "pending",
        args_json: JSON.stringify({ to: "b.lefevre@orange.fr", subject: "Facture F-2026-118, relance" }) }] });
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

const newSent = () => ({ plan: [], agentic: [], broker: [], edit: [], workflow: [], brokerGone: false, gone: [] });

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
      assert.match(sub, /^6 demandes, la plus ancienne il y a 2 h$/, "le courtier n'entre pas dans le compteur de /api/day");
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
      assert.match(await page.locator(".v2av-decide__note").textContent(), /^Valable jusqu’au /);

      // Run agentique : l'outil et ses arguments, le coût estimé, l'IA qui demande.
      await row(page, "Lefèvre").click();
      await page.locator(".v2av-code").waitFor();
      assert.deepEqual(await factLabels(page), ["Ce qui va se passer", "Coût"]);
      assert.match(await page.locator(".v2av-crumb").textContent(), /demandé par claude il y a 1[23] min/);
      assert.equal(await page.locator(".v2av-crumb .v2-av").getAttribute("title"), "Claude");
      assert.match(await page.locator(".v2av-code").textContent(), /"to": "b\.lefevre@orange\.fr"/);
      assert.equal(await primary(page).textContent(), "Approuver et reprendre");

      // Approbation Telegram : lecture seule.
      await row(page, "note de version").click();
      await page.locator(".v2av-decide__note", { hasText: "Se décide sur Telegram" }).waitFor();
      assert.equal(await page.locator(".v2av-facts, .v2av-go, .v2av-deny, .v2av-self").count(), 0);

      // Courtier : cinq lignes, jamais « Préparé par ».
      await row(page, "PR #412").click();
      await page.locator(".v2av-box__body", { hasText: "Le cache n’expire jamais" }).waitFor();
      assert.deepEqual(await factLabels(page), ["Ce qui va se passer", "Destinataire", "Concerné", "Réversible", "Coût"]);
      assert.equal(await page.locator(".v2av-rev").textContent(), "Oui, supprimable");
      assert.equal(await page.locator(".v2av-alerts li").textContent(), "@mbertin");
      assert.equal(await page.locator(".v2av-self").count(), 0, "aucune source à ouvrir");
    } finally {
      await ctx.close();
    }
  });

  it("réponse réelle à une question, refus réel d'un workflow, compteur suivi", async () => {
    const { ctx, page } = await openInbox();
    try {
      const count = page.locator(".v2-side .v2-count");
      assert.equal(await count.textContent(), "6");
      await row(page, "quel ton").click();
      await page.getByRole("button", { name: OPTIONS[1], exact: true }).click();
      assert.equal(await page.getByLabel("Votre réponse", { exact: true }).inputValue(), OPTIONS[1]);
      await primary(page).click();
      await row(page, "quel ton").waitFor({ state: "detached" });
      await page.locator(".v2-side .v2-count", { hasText: "5" }).waitFor();
      // L'élément suivant prend sa place.
      assert.equal(await page.locator(".v2av-row[aria-current]").locator("b").textContent(), "Mettre à jour 7 dépendances mineures");
      const answered = await api(page, "GET", "/api/questions?status=answered");
      assert.deepEqual(answered.questions.map((q) => [q.id, q.answer]), [["va-q-ton", OPTIONS[1]]]);

      await row(page, "newsletters").click();
      await page.locator(".v2av-steps").waitFor();
      await page.locator(".v2av-deny").click();
      await row(page, "newsletters").waitFor({ state: "detached" });
      await page.locator(".v2-side .v2-count", { hasText: "4" }).waitFor();
      const wf = await api(page, "GET", "/api/workflows/va-wf");
      assert.equal(wf.workflow.status, "cancelled");
    } finally {
      await ctx.close();
    }
  });

  it("plan (simulé) : confirmation réémise puis approuvée ; run agentique et courtier : corps vérifiés", async () => {
    await freshRateWindow();
    const { ctx, page, sent } = await openInbox();
    try {
      await row(page, "dépendances").click();
      await page.locator(".v2av-plan").waitFor();
      assert.equal(await page.locator(".v2av-plan").textContent(), PLAN);
      assert.match(await page.locator(".v2av-crumb").textContent(), /^Mission, facturation-api\/plan préparé par le conseil il y a 2 h$/);
      assert.deepEqual(await factLabels(page), ["Ce qui va se passer"]);
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "réémis sans nouvel appel IA" }).waitFor();
      assert.equal(await row(page, "dépendances").count(), 1, "rien n'est retiré tant que le plan n'est pas approuvé");
      await primary(page).click();
      await row(page, "dépendances").waitFor({ state: "detached" });
      assert.deepEqual(sent.plan, [{ decision: "approved", confirm_id: "k1" }, { decision: "approved", confirm_id: "k2" }]);

      await row(page, "Lefèvre").click();
      await page.locator(".v2av-code").waitFor();
      await primary(page).click();
      // Re-pause : la demande revient avec le nouvel appel, jamais l'ancien.
      await row(page, "Lefèvre").click();
      await page.locator(".v2av-box__head", { hasText: "gmail.label" }).waitFor();
      assert.match(await page.locator(".v2av-code").textContent(), /"label": "Relances"/);
      await primary(page).click();
      await row(page, "Lefèvre").waitFor({ state: "detached" });
      assert.deepEqual(sent.agentic, [{ decision: "approved" }, { decision: "approved" }]);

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

  it("« Je le fais moi-même » ouvre la source sans décider ; courtier éteint, rien de lui ; workflow arrêté sur une étape", async () => {
    const extraDay = [{ id: "workflow:va-wf-pause", title: "Classer les factures d’octobre", status: "pending_approval", at: ago(20 * MIN), target: { nav: "proposals" } },
      { id: "workflow:va-wf-fail", title: "Envoyer le relevé", status: "pending_approval", at: ago(25 * MIN), target: { nav: "proposals" } }];
    const { ctx, page, sent } = await openInbox({ brokerOff: true, extraDay });
    try {
      assert.equal(await row(page, "PR #412").count(), 0);
      // Accord consommé puis exécution en échec (400) : plus aucun bouton sur ce workflow.
      await row(page, "Envoyer le relevé").click();
      await page.locator(".v2av-steps").waitFor();
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "outil mail.send introuvable" }).waitFor();
      await page.locator(".v2av-decide__note", { hasText: "Ce workflow ne se décide plus ici" }).waitFor();
      assert.equal(await page.locator(".v2av-go, .v2av-deny").count(), 0);
      delete sent.failed;
      await row(page, "factures d’octobre").click();
      await page.locator(".v2av-steps").waitFor();
      await primary(page).click();
      // Accord pris, arrêt sur une étape : elle s'affiche ici, exacte, et le workflow reste listé.
      await page.locator(".v2av-sec h3", { hasText: "L’étape à confirmer" }).waitFor();
      assert.match(await page.locator(".v2av-code").textContent(), /"path": "factures\/octobre\.csv"/);
      assert.equal(await page.locator(".v2av-facts dd").first().innerText(), "Exécuter l’étape 1 : Écrire le classement\nPuis le workflow reprend");
      assert.equal(await primary(page).textContent(), "Approuver cette étape");
      await page.locator(".v2av-row", { hasText: "Workflow, étape à confirmer" }).waitFor();
      // Durable : après rechargement, l'étape est toujours là.
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
      await page.locator(".v2av-row", { hasText: "Workflow, étape à confirmer" }).click();
      await page.locator(".v2av-sec h3", { hasText: "L’étape à confirmer" }).waitFor();
      assert.equal(await page.locator(".v2av-self").count(), 0, "aucun autre écran ne traite cette étape");
      await primary(page).click();
      await row(page, "factures d’octobre").waitFor({ state: "detached" });
      assert.deepEqual(sent.workflow, [{ decision: "approved", payload_sha256: "h" }, { decision: "approved", confirm_id: "wf-cf" }]);
      sent.workflow.length = 0;
      await row(page, "Quel jour").click();
      await page.locator(".v2av-self").click();
      await page.locator(".bclaude__conv--active", { hasText: "Avis Google de septembre" }).waitFor();
      assert.equal((await api(page, "GET", "/api/questions?status=pending")).questions.some((q) => q.id === "va-q-libre"), true);
      assert.deepEqual(sent, { ...newSent(), gone: ["workflow:va-wf-pause"] });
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
      for (const sel of [".v2av-go", ".v2av-self", ".v2av-back"]) {
        const b = await page.locator(sel).boundingBox();
        assert.ok(b.height >= 44, `${sel} : ${b.height} px`);
      }
      assert.equal(await page.locator(".v2av-self").innerText(), "Moi-même");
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
        return json(route, { ...day, to_validate: { items: [], total: 0 } });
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
  it("erreurs en clair : confirmation d'outil changée relue sans accord, confirmation de plan périmée relue, texte refusé, journée injoignable", async () => {
    await freshRateWindow();
    const stale = [];
    const { ctx, page, sent } = await openInbox();
    try {
      let runReads = 0;
      await page.route(/\/api\/(agentic\/runs\/va-run|tools\/pending|engine\/runs\/va-mission\/approve-plan|broker\/effects\/va-fx\/edit)$/, (route) => {
        const path = new URL(route.request().url()).pathname;
        // Le run repart ailleurs et s'arrête sur une autre confirmation entre l'affichage et le clic.
        if (path === "/api/agentic/runs/va-run") {
          runReads += 1;
          return json(route, { ok: true, events: [], run: { id: "va-run", goal: "Relancer M. Lefèvre pour la facture F-2026-118", model: "claude",
            status: "needs_confirm", pending_tool_id: runReads === 1 ? "gmail.send" : "gmail.label", confirm_id: runReads === 1 ? "va-confirm" : "va-confirm-2", created_at: ago(14 * MIN) } });
        }
        if (path === "/api/tools/pending") {
          return json(route, { ok: true, pending: [
            { id: "va-confirm", tool_id: "gmail.send", args_json: "{}", risk_level: "high", reason: "", estimated_cost: null, expires_at: ahead(MIN) },
            { id: "va-confirm-2", tool_id: "gmail.label", args_json: "{}", risk_level: "low", reason: "", estimated_cost: null, expires_at: ahead(MIN) },
          ] });
        }
        if (path.endsWith("/edit")) return json(route, { ok: false, error: "texte_refuse" }, 422);
        stale.push(route.request().postDataJSON());
        return json(route, { ok: false, code: "PLAN_CONFIRM_STALE", error: "la confirmation affichée n'est plus la confirmation active — rafraîchis le plan" }, 409);
      });
      await row(page, "Lefèvre").click();
      await page.locator(".v2av-box__head", { hasText: "gmail.send" }).waitFor();
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "La demande a changé" }).waitFor();
      await page.locator(".v2av-box__head", { hasText: "gmail.label" }).waitFor();
      assert.deepEqual(sent.agentic, [], "rien n'est envoyé pour une confirmation non affichée");

      await row(page, "dépendances").click();
      await page.locator(".v2av-plan").waitFor();
      await primary(page).click();
      await page.locator(".v2av-decide__err", { hasText: "rafraîchis le plan" }).waitFor();
      assert.equal(await page.locator(".v2av-plan").count(), 1, "plan relu, toujours affiché");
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

    // Courtier en panne (500, pas le 404 de la gate) et questions illisibles : la liste se dit incomplète,
    // et une question dont le texte complet manque ne se répond pas ici.
    const partial = await harness.newPage({ beforeGoto: async (p) => {
      await p.route(/\/api\/broker\/effects$/, (route) => json(route, { ok: false, error: "boom" }, 500));
      await p.route(/\/api\/questions\?/, (route) => json(route, { ok: false, error: "boom" }, 500));
    } });
    try {
      await partial.page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
      await partial.page.locator(".v2av-alert", { hasText: "Source indisponible, liste incomplète : les actions externes du courtier, le détail des questions." }).waitFor();
      await row(partial.page, "prévenir M. Garnier").click();
      await partial.page.locator(".v2av-decide__note", { hasText: "Question illisible pour l’instant" }).waitFor();
      assert.equal(await partial.page.locator(".v2av-go").count(), 0);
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
});
