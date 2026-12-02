// Interface v3, écran À valider (1.7), vrai serveur de labo : lignes de 44 px, détail ≤ 720 px, filtres en
// contrôle segmenté, J/K et ↑/↓, « à renouveler » distinct, squelette, état vide, 390 px. Runs agentiques simulés.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
before(async () => {
  harness = await startHarness({ port: 8998, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath);
  try {
    const at = new Date(Date.now() - 60 * 60_000).toISOString();
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("av-conv", "Pose Garnier", "direct", at, at);
    db.prepare("INSERT INTO approvals(id,kind,ref_id,subject,payload_json,status,created_at) VALUES(?,?,?,?,?,?,?)").run("av-q", "question", "av-conv",
      "Quel jour pour la pose ?", JSON.stringify({ conversation_id: "av-conv", question: "Quel jour pour la pose ?", options: ["Mardi", "Jeudi"] }), "pending", at);
  } finally { db.close(); }
}, { timeout: 120_000 });
after(async () => harness?.close());

const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => undefined);
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const RUNS = { "av-a": "Relancer M. Lefèvre pour la facture F-2026-118", "av-b": "Envoyer le devis Perrin" };

async function mock(page, opts) {
  await page.route(/\/api\/(day$|day\/fiche\/(agentic_run|engine_plan)|agentic\/runs\/av-|engine\/runs\/av-p|tools\/pending)/, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    const plan = opts.plan;
    // Plan expiré (« à renouveler ») : le premier clic le fait réémettre, sans l'approuver (PLAN_CONFIRM_REISSUED).
    const run = () => ({ id: "av-p", goal: "Mettre à jour 7 dépendances", status: "awaiting_plan_approval", access_mode: "WRITE", created_at: ago(90),
      confirm_id: plan.sent.length ? "k2" : "k1", plan_preview: plan.sent.length ? "1. Monter les dépendances" : null, plan_confirm_reissue_available: !plan.sent.length });
    if (plan && path.endsWith("/approve-plan")) {
      plan.sent.push(route.request().postDataJSON());
      return json(route, { ok: false, code: "PLAN_CONFIRM_REISSUED", error: "Le même plan a été réémis.", requires_reapproval: true, run: run() }, 409);
    }
    if (plan && path === "/api/engine/runs/av-p") return json(route, { ok: true, run: run() });
    if (plan && path.includes("engine_plan")) {
      const v = (valeur) => ({ valeur });
      return json(route, { ok: true, fiche: { type: "engine_plan", id: "av-p", confirm_id: run().confirm_id, quoi: v("Exécuter le plan"), cible: v(null), cout: v(null),
        reversible: v(null), prepare_par: v(null), apercu: v(run().plan_preview) } });
    }
    const id = Object.keys(RUNS).find((k) => path.includes(k));
    if (path === "/api/day") {
      if (opts.slow) await new Promise((r) => setTimeout(r, 1_500));
      const day = await route.fetch().then((r) => r.json()).catch(() => null);
      if (!day) return undefined;
      // av-b : confirmation expirée, « à renouveler » (contrat #271).
      const runs = Object.keys(RUNS).map((k, i) => ({ id: `agentic_run:${k}`, title: RUNS[k], status: "needs_confirm", at: ago(5 + i),
        target: { nav: "agentic-runs" }, agent_ids: [], state: k === "av-b" ? "to_renew" : "ready" }));
      const items = opts.empty ? [] : plan ? [{ id: "engine_plan:av-p", title: "Mettre à jour 7 dépendances", status: "awaiting_plan_approval", at: ago(1),
        target: { nav: "engine-runs" }, agent_ids: [], state: "to_renew" }] : [...runs, ...day.to_validate.items];
      return json(route, { ...day, to_validate: { items, total: items.length, ready: items.filter((i) => i.state !== "to_renew").length, to_renew: items.filter((i) => i.state === "to_renew").length } });
    }
    // av-a : confirmation vivante et fiche lisible, donc approuvable ; av-b expirée.
    if (path === "/api/tools/pending") return json(route, { ok: true, pending: [{ id: "cf-av-a", tool_id: "gmail.send", risk_level: "high", status: "pending",
      expires_at: new Date(Date.now() + 3_600_000).toISOString(), action_sha256: "a".repeat(64), args_json: "{}" }] });
    if (path === "/api/day/fiche/agentic_run:av-a") {
      const v = (valeur) => ({ valeur });
      return json(route, { ok: true, fiche: { type: "agentic_run", id: "av-a", confirm_id: "cf-av-a", quoi: v("Envoyer un e-mail à b.lefevre@orange.fr"), cible: v(null),
        cout: v(null), reversible: v(null), prepare_par: v("claude"), apercu: v("Objet : Facture F-2026-118, relance\n\nBonjour Monsieur Lefèvre,\n" + "Ligne du courriel. ".repeat(40)) } });
    }
    if (path.endsWith("/approve")) return json(route, { ok: true, status: "running", run_id: id, cancellable: true, effect_started_at: null });
    if (path.startsWith("/api/day/fiche/")) return json(route, { ok: false, error: "introuvable" }, 404);
    return json(route, { ok: true, events: [], run: { id, conversation_id: "av-conv", goal: RUNS[id], model: "claude", status: "needs_confirm",
      pending_tool_id: "gmail.send", confirm_id: `cf-${id}`, created_at: ago(5) } });
  });
}

const setFeature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);

async function openInbox(opts = {}) {
  const { ctx, page } = await harness.newPage({ width: opts.width, height: opts.height, beforeGoto: (p) => mock(p, opts) });
  for (const k of ["ui.v2.enabled", "ui.v3.enabled"]) assert.equal((await setFeature(page, k, true)).ok, true, k);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
  if (opts.width) await page.getByRole("button", { name: "Ouvrir le menu" }).click();
  await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: /^À valider/ }).click();
  return { ctx, page };
}

const inView = (loc) => loc.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
const rows = (page) => page.locator("[data-slot=list-row]");
const heading = (page) => page.locator("#v2av-h");

describe("interface v3 : À valider", () => {
  it("lignes de 44 px, détail ≤ 720 px, filtres, J/K et ↑/↓, « à renouveler » distinct de « prête à approuver »", async () => {
    const { ctx, page } = await openInbox();
    try {
      await rows(page).nth(2).waitFor();
      assert.deepEqual([...new Set(await rows(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height)))], [44]);
      assert.ok((await page.locator("[data-slot=decision-card]").evaluate((e) => e.getBoundingClientRect().width)) <= 720);
      const row = (t) => rows(page).filter({ hasText: t });
      await row(RUNS["av-a"]).getByText("prête à approuver").waitFor();
      await row(RUNS["av-b"]).getByText("à renouveler", { exact: true }).waitFor();
      assert.equal(await row("Quel jour").getByText("à répondre").count(), 1);

      const filters = page.getByRole("radiogroup", { name: "Filtrer les demandes" });
      assert.deepEqual(await filters.getByRole("radio").allInnerTexts(), ["Tout 3", "Actions 2", "Questions 1"]);
      await filters.getByRole("radio", { name: "Questions 1" }).click();
      assert.deepEqual(await rows(page).allInnerTexts().then((t) => t.map((x) => x.split("\n")[0])), ["Quel jour pour la pose ?"]);
      await filters.getByRole("radio", { name: "Tout 3" }).click();

      // J/K et flèches : la ligne choisie et la carte suivent ; la carte prend le focus (Entrée décide).
      const first = await heading(page).innerText();
      await page.keyboard.press("j");
      await page.waitForFunction((t) => document.getElementById("v2av-h")?.textContent !== t, first);
      const second = await heading(page).innerText();
      assert.equal(await rows(page).nth(1).getAttribute("aria-current"), "true");
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-slot") === "decision-card");
      await page.keyboard.press("ArrowDown");
      assert.equal(await rows(page).nth(2).getAttribute("aria-current"), "true");
      await page.keyboard.press("k");
      await page.keyboard.press("ArrowUp");
      await page.waitForFunction((t) => document.getElementById("v2av-h")?.textContent === t, first);
      assert.notEqual(first, second);
      assert.equal(await rows(page).nth(0).getAttribute("aria-current"), "true");
    } finally { await ctx.close(); }
  });

  it("chargement en squelette sans le mot « Chargement » ; état vide v3 avec son action", async () => {
    const slow = await openInbox({ slow: true, empty: true });
    try {
      await slow.page.locator("[data-slot=a-valider] [data-slot=skeleton]").first().waitFor();
      assert.equal(await slow.page.getByText(/Chargement/).count(), 0);
      await slow.page.getByText("Rien à valider.", { exact: true }).waitFor();
      await slow.page.getByText("Les demandes des IA et les propositions de la surveillance autonome arrivent ici. Vous les recevez aussi sur Telegram si vous l’avez activé.").waitFor();
      await slow.page.getByRole("button", { name: "Régler les notifications" }).waitFor();
    } finally { await slow.ctx.close(); }
  });

  it("390 px : la liste, puis la demande (Approuver et repli visibles sans défiler) et son retour ; aucun débordement", async () => {
    const { ctx, page } = await openInbox({ width: 390, height: 844 });
    try {
      await rows(page).first().click();
      await heading(page).waitFor();
      assert.equal(await rows(page).first().isVisible(), false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
      // Approuver à l'écran sans défiler (actions collées en bas), puis la ligne repliée aussi.
      const go = page.locator("[data-slot=decision-card]").getByRole("button", { name: /^Approuver/ });
      await go.waitFor();
      assert.equal(await inView(go), true, "Approuver visible sans défiler");
      await go.click();
      const line = page.locator("[data-slot=decided-line]").first();
      await line.waitFor();
      assert.equal(await inView(line), true, "ligne repliée visible");
      await page.getByRole("button", { name: "À valider", exact: true }).click();
      await rows(page).first().waitFor();
    } finally { await ctx.close(); }
  });

  it("plan à renouveler : « Renouveler » le fait réémettre sans l'approuver, puis « Approuver le plan »", async () => {
    const plan = { sent: [] };
    const { ctx, page } = await openInbox({ plan });
    try {
      await rows(page).first().getByText("à renouveler", { exact: true }).waitFor();
      await page.locator("[data-slot=decision-card]").getByRole("button", { name: /^Renouveler/ }).click();
      await page.locator("[data-slot=decision-card]").getByRole("button", { name: /^Approuver le plan/ }).waitFor();
      assert.deepEqual(plan.sent, [{ decision: "approved", confirm_id: "k1" }]);
    } finally { await ctx.close(); }
  });
});
