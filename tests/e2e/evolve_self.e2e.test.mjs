// « Faire évoluer Boby » — parcours navigateur réel sur une instance candidate
// (harness.mjs : SQLite jetable, port dédié, aucun secret, aucun appel IA).
//
// Deux volets :
//   1. contrat UI avec l'endpoint SIMULÉ (page.route) : ce que le navigateur
//      envoie, refuse, affiche, et le blocage du double-clic ;
//   2. API et persistance réelles, disponibilité fournisseur simulée : mission
//      créée par l'interface, refus
//      serveur observé depuis le navigateur, persistance après rafraîchissement
//      et après redémarrage de l'instance, auto-audit toujours accessible, live
//      inchangé. Aucune inférence ni exécution complète qualifiée ici.
//      Captures et journal dans BOBY_EVOLUTION_PROOF_DIR (ou
//      artifacts/boby-evolution/proofs/e2e).

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { startHarness } from "./harness.mjs";
import { configFingerprint } from "../../src/server/connectors/registry.ts";

const REPO = resolve(import.meta.dirname, "../..");
// Captures + journal : hors du dépôt par défaut (aucun fichier non suivi créé
// par une campagne) ; BOBY_EVOLUTION_PROOF_DIR (absolu) pour les conserver.
const PROOF_DIR = process.env.BOBY_EVOLUTION_PROOF_DIR && isAbsolute(process.env.BOBY_EVOLUTION_PROOF_DIR)
  ? process.env.BOBY_EVOLUTION_PROOF_DIR
  : mkdtempSync(join(tmpdir(), "boby-evolution-proofs-"));
const LIVE_CHECKOUT = process.env.BOBY_LIVE_CHECKOUT || null;

const GOAL =
  "Ajoute au panneau Moteur un compteur « précis » de caractères, sans casser l'auto-audit.";
const SHORT_GOAL = "trop court";

let harness;
const journal = { commit: null, base_url: null, started_at: new Date().toISOString(), steps: [], console_errors: [], network: [] };
let shot = 0;

function record(step, result, extra = {}) {
  journal.steps.push({ at: new Date().toISOString(), step, result, ...extra });
}

async function snap(page, label) {
  shot += 1;
  const file = join(PROOF_DIR, `${String(shot).padStart(2, "0")}-${label}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

function json(route, status, body) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function liveSnapshot() {
  if (!LIVE_CHECKOUT) return null;
  return {
    head: execFileSync("git", ["-C", LIVE_CHECKOUT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    status: execFileSync("git", ["-C", LIVE_CHECKOUT, "status", "--porcelain"], { encoding: "utf8" }),
  };
}

function armGovernance(dbPath) {
  const db = new DatabaseSync(dbPath);
  for (const key of ["engine.enabled", "engine.plan_approval.enabled"]) {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, "true");
  }
  db.close();
}

function seedLabParticipant(dbPath) {
  const db = new DatabaseSync(dbPath);
  // Fixture de persistance uniquement, comme evolve_self_restart.test.ts :
  // labSpawnEnv ne transmet aucune configuration fournisseur ni clé. Le CLI
  // Claude reste absent ; ceci ne prouve aucune inférence ni mission réelle.
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
    "connector_inference_health",
    JSON.stringify({
      claude: {
        ok: true,
        available: true,
        authenticated: true,
        inference_tested: true,
        failed: false,
        tested_at: new Date().toISOString(),
        detail: "fixture E2E de persistance, aucune sonde réelle",
        config_fingerprint: configFingerprint({}),
      },
    }),
  );
  db.close();
}

async function openMissions(page) {
  await page.getByRole("button", { name: "Missions", exact: true }).first().click();
  await page.getByRole("region", { name: "Faire évoluer Boby" }).waitFor();
}

function evolveControls(page) {
  const region = page.getByRole("region", { name: "Faire évoluer Boby" });
  return {
    region,
    field: region.getByRole("textbox", { name: "Objectif d'évolution" }),
    launch: region.getByRole("button", { name: "Lancer l'évolution" }),
  };
}

function watchPage(page) {
  page.on("pageerror", (error) => journal.console_errors.push({ kind: "pageerror", text: String(error) }));
  page.on("console", (msg) => {
    if (msg.type() === "error") journal.console_errors.push({ kind: "console.error", text: msg.text() });
  });
  page.on("request", (req) => {
    if (/\/api\/engine\//.test(req.url())) journal.network.push({ at: new Date().toISOString(), method: req.method(), url: req.url() });
  });
}

before(async () => {
  mkdirSync(PROOF_DIR, { recursive: true });
  harness = await startHarness({ port: 8823 });
  armGovernance(harness.dbPath);
  journal.commit = execFileSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  journal.base_url = harness.baseUrl;
}, { timeout: 120_000 });

after(async () => {
  journal.finished_at = new Date().toISOString();
  writeFileSync(join(PROOF_DIR, "journal.json"), JSON.stringify(journal, null, 2));
  console.log(`preuves navigateur : ${PROOF_DIR}`);
  if (harness) await harness.close();
});

describe("Faire évoluer Boby — contrat UI (endpoint simulé)", () => {
  it("expose la section, le champ, le compteur, et refuse sous 20 caractères", async () => {
    const { ctx, page } = await harness.newPage();
    watchPage(page);
    try {
      await openMissions(page);
      const { region, field, launch } = evolveControls(page);
      assert.match(await region.innerText(), /clone isolé/i);
      await assert.rejects(async () => { throw new Error(await launch.isEnabled() ? "activé" : "désactivé"); }, /désactivé/);
      await field.fill("a".repeat(19));
      assert.match(await region.innerText(), /19 \/ 4000/);
      assert.equal(await launch.isEnabled(), false);
      await field.fill("a".repeat(20));
      assert.match(await region.innerText(), /20 \/ 4000/);
      assert.equal(await launch.isEnabled(), true);
      await page.getByRole("button", { name: "Auto-audit de boby" }).waitFor();
      record("section/champ/compteur/seuil 20", "PASS");
    } finally {
      await ctx.close();
    }
  });

  it("affiche l'erreur renvoyée par le serveur", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await target.route(/\/api\/engine\/evolve-self$/, (route) =>
          json(route, 400, { ok: false, error: "objectif refusé par le serveur (simulé)" }));
      },
    });
    watchPage(page);
    try {
      await openMissions(page);
      const { field, launch } = evolveControls(page);
      await field.fill(GOAL);
      await launch.click();
      await page.getByText("objectif refusé par le serveur (simulé)").waitFor();
      record("erreur serveur visible", "PASS");
    } finally {
      await ctx.close();
    }
  });

  it("envoie l'objectif tel quel à l'endpoint réel, bloque le double-clic, ouvre la conversation", async () => {
    const calls = [];
    let targetConversationId = null;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await target.route(/\/api\/engine\/evolve-self$/, async (route) => {
          calls.push(route.request().postDataJSON());
          await new Promise((r) => setTimeout(r, 400));
          return json(route, 202, { ok: true, mode: "evolution", conversation_id: targetConversationId, project_id: "p-simule" });
        });
      },
    });
    watchPage(page);
    try {
      // Conversation réelle : le succès doit basculer l'application dessus.
      targetConversationId = await page.evaluate(async () => {
        const r = await fetch("/api/conversations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "cible simulée d'évolution" }),
        });
        return (await r.json()).id;
      });
      await openMissions(page);
      const { field, launch } = evolveControls(page);
      await field.fill(GOAL);
      const switched = page.waitForRequest(
        (req) => req.url().includes(`/api/engine/runs?conversation_id=${encodeURIComponent(targetConversationId)}`),
        { timeout: 15_000 },
      );
      await launch.dblclick();
      await switched;
      await new Promise((r) => setTimeout(r, 600));
      assert.equal(calls.length, 1, "un double-clic ne doit produire qu'une requête");
      assert.equal(calls[0].goal, GOAL, "objectif transmis sans remplacement");
      record("double-clic bloqué, objectif exact, conversation ouverte", "PASS", { conversation_id: targetConversationId });
    } finally {
      await ctx.close();
    }
  });
});

describe("Faire évoluer Boby — parcours réel sur l'instance candidate", () => {
  it("affiche le refus sans participant validé et ne lance aucune mission", async () => {
    const { ctx, page } = await harness.newPage();
    watchPage(page);
    try {
      await openMissions(page);
      const { field, launch } = evolveControls(page);
      await field.fill(GOAL);
      const response = page.waitForResponse((r) =>
        r.url().endsWith("/api/engine/evolve-self") && r.request().method() === "POST");
      await launch.click();
      const refused = await response;
      const body = await refused.json();
      assert.equal(refused.status(), 409);
      assert.equal(body.code, "NO_COUNCIL_PARTICIPANTS");
      await page.getByText(body.error, { exact: true }).waitFor();
      const runs = await page.evaluate(async () =>
        (await (await fetch("/api/engine/runs?scope=active&limit=50")).json()).runs);
      assert.equal(runs.some((run) => run.goal === GOAL), false);
      record("council absent : refus visible, aucune mission active", "PASS", { code: body.code });
    } finally {
      await ctx.close();
    }
  });

  it("crée une mission d'évolution persistante, visible après rafraîchissement et redémarrage", async () => {
    seedLabParticipant(harness.dbPath);
    // Recharge la fixture sans attendre le délai de relecture du cache vide.
    await harness.restartServer();
    const liveBefore = liveSnapshot();
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        // Le listing fait un préflight du CLI absent : il invaliderait la
        // fixture de santé. Seul ce GET est simulé, jamais l'API des missions.
        await target.route(/\/api\/connectors(?:\?|$)/, (route) => {
          if (route.request().method() !== "GET") return route.fallback();
          return json(route, 200, { connectors: [], tier2Enabled: false });
        });
      },
    });
    record("précondition de persistance", "FIXTURE", {
      provider_health_simulated: true,
      mocked_routes: ["GET /api/connectors"],
      real_inference_tested: false,
    });
    watchPage(page);
    try {
      await openMissions(page);
      record("ouverture Moteur", "PASS", { screenshot: await snap(page, "moteur-avant") });
      const { field, launch } = evolveControls(page);

      // Refus côté navigateur (bouton inerte) ET côté serveur (400 observé depuis la page).
      await field.fill(SHORT_GOAL);
      assert.equal(await launch.isEnabled(), false);
      const shortStatus = await page.evaluate(async (goal) => {
        const r = await fetch("/api/engine/evolve-self", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ goal }),
        });
        return { status: r.status, body: await r.json() };
      }, SHORT_GOAL);
      assert.equal(shortStatus.status, 400);
      record("objectif trop court refusé (bouton inerte + serveur 400)", "PASS", { server: shortStatus, screenshot: await snap(page, "objectif-trop-court") });

      // Objectif valide → mission lancée depuis l'interface.
      await field.fill(GOAL);
      const response = page.waitForResponse((r) =>
        r.url().endsWith("/api/engine/evolve-self") && r.request().method() === "POST");
      await launch.click();
      const launched = await response;
      assert.equal(launched.status(), 202, await launched.text());
      const card = page.locator(".wf-banner", { hasText: GOAL.slice(0, 60) }).first();
      await card.waitFor({ timeout: 30_000 });
      await card.getByText("attente approbation du plan").waitFor({ timeout: 45_000 });
      assert.match(await card.innerText(), /Évolution de boby/);
      record("mission lancée, conversation ouverte, objectif affiché, attente d'approbation", "PASS", { screenshot: await snap(page, "mission-creee") });

      const active = await page.evaluate(async () => (await (await fetch("/api/engine/runs?scope=active&limit=50")).json()).runs);
      const mission = active.find((r) => r.goal === GOAL);
      assert.ok(mission, "mission listée parmi les missions actives");
      assert.equal(mission.mode, "evolution");
      assert.equal(mission.status, "awaiting_plan_approval");
      journal.mission_id = mission.id;
      journal.conversation_id = mission.conversation_id;
      record("mission active listée", "PASS", { mission_id: mission.id });

      // Rafraîchissement : la mission et son objectif restent visibles.
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".bclaude__top");
      await openMissions(page);
      await page.getByText(GOAL.slice(0, 60)).first().waitFor({ timeout: 20_000 });
      record("après rafraîchissement : mission visible", "PASS", { screenshot: await snap(page, "apres-rafraichissement") });

      // Redémarrage de l'instance candidate (même base), puis nouvelle vérification.
      await harness.restartServer();
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".bclaude__top");
      await openMissions(page);
      const afterRestart = await page.evaluate(async (cid) => {
        const r = await fetch(`/api/engine/runs?conversation_id=${encodeURIComponent(cid)}`);
        return (await r.json()).runs[0];
      }, mission.conversation_id);
      assert.equal(afterRestart.id, mission.id);
      assert.equal(afterRestart.mode, "evolution");
      assert.equal(afterRestart.goal, GOAL);
      await page.getByText(GOAL.slice(0, 60)).first().waitFor({ timeout: 20_000 });
      record("après redémarrage : mission, mode, objectif retrouvés", "PASS", { status: afterRestart.status, screenshot: await snap(page, "apres-redemarrage") });

      // L'auto-audit historique reste accessible.
      const audit = page.getByRole("button", { name: "Auto-audit de boby" });
      await audit.waitFor();
      assert.equal(await audit.isEnabled(), true);
      record("auto-audit accessible", "PASS");

      if (liveBefore) {
        const liveAfter = liveSnapshot();
        assert.deepEqual(liveAfter, liveBefore, "le checkout live ne doit pas changer");
        record("checkout live inchangé", "PASS", { head: liveAfter.head });
      } else {
        record("checkout live inchangé", "NOT_RUN", { reason: "BOBY_LIVE_CHECKOUT non défini" });
      }
      assert.deepEqual(journal.console_errors.filter((e) => e.kind === "pageerror"), []);
    } finally {
      await ctx.close();
    }
  });
});
