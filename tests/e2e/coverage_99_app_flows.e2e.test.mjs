// Parcours applicatifs de `src/web/App.tsx` : passerelles d'authentification,
// sélection des agents, cycle complet d'un ordre de travail, allowlist de
// l'exécutant et coquille historique (?ui=legacy).
//
// Honnêteté des substitutions : rien n'est simulé À L'INTÉRIEUR de l'UI. Les
// seules réponses substituées le sont à la frontière HTTP/WebSocket, avec les
// formes réelles du protocole (cf. src/web/lib/api.ts et lib/types.ts), pour
// reproduire des états serveur qu'aucun laboratoire hors-ligne ne peut
// produire : 5xx sur whoami, connecteur en panne, cage d'exécution refusée,
// journal d'exécutant, refus sans message. Chaque assertion porte sur un
// comportement observable (DOM, aria, navigation, stockage local) qui
// casserait si App.tsx changeait.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8850 });
}, { timeout: 300_000 });

after(async () => {
  if (harness) await harness.close();
});

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Réponse JSON brute — sert à reproduire une charge utile non conforme. */
const raw = (route, body, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body });

/** Forme réelle de ConnectorInfo (src/web/lib/types.ts). */
function connector(id, displayName, ok, detail) {
  return {
    id,
    displayName,
    tier: 1,
    kind: "cli",
    experimental: false,
    requiresManualLogin: false,
    supportsGroupDebate: true,
    supportsStreaming: true,
    enabled: true,
    health: ok === null ? null : {
      ok,
      available: true,
      authenticated: ok,
      inference_tested: true,
      failed: !ok,
      detail,
    },
  };
}

const CONNECTORS = [
  connector("claude", "Claude", true, "prêt"),
  connector("codex", "Codex", false, "quota épuisé"),
  connector("gemini", "Gemini", null, "sonde non exécutée"),
  { ...connector("kimi", "Kimi", true, "prêt"), enabled: false },
];

/** N'intercepte que /api/connectors — pas /api/connectors/marketplace ni …/killswitch. */
const CONNECTORS_URL = /\/api\/connectors(?:\?|$)/;
const CONNECTORS_TEST_URL = /\/api\/connectors\/test(?:\?|$)/;
const SETTINGS_URL = /\/api\/settings(?:\?|$)/;
const ROOT_A = "/tmp/boby-lab-root";
const ROOT_B = "/tmp/boby-lab-root/annexe";

function settingsBody(allowedRoots) {
  return {
    tier2Enabled: false,
    allowedRoots,
    autoVerify: true,
    port: 8850,
  };
}

async function routeConnectors(page, connectors = CONNECTORS) {
  await page.route(CONNECTORS_URL, (route) =>
    route.request().method() === "GET"
      ? json(route, { connectors, tier2Enabled: false })
      : route.fallback());
  await page.route(CONNECTORS_TEST_URL, (route) =>
    route.request().method() === "POST"
      ? json(route, { connectors, tier2Enabled: false })
      : route.fallback());
}

/** Attend qu'un texte apparaisse n'importe où dans la page. */
const waitForText = (page, needle, timeout = 15_000) =>
  page.waitForFunction(
    (text) => document.body.innerText.includes(text),
    needle,
    { timeout },
  );

describe("gate 99 — parcours applicatifs de App", () => {
  it("affiche l'échec de whoami, réessaie, puis monte l'atelier", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?classroom=1",
      readySelector: "[role=alert]",
      beforeGoto: async (target) => {
        await target.route("**/api/auth/whoami", (route) =>
          json(route, { error: "backend indisponible" }, 503));
      },
    });
    try {
      const alert = page.getByRole("alert");
      await alert.waitFor({ timeout: 20_000 });
      assert.match(await alert.innerText(), /Impossible de vérifier votre connexion/);
      // Un 5xx n'est PAS « non authentifié » : montrer l'écran de login ferait
      // croire à une session expirée et pousserait à recoller un token.
      assert.equal(await page.locator(".login-cl__input").count(), 0);
      assert.equal(await page.getByRole("heading", { name: "Atelier" }).count(), 0);

      // whoami répond de nouveau, mais lentement : le réessai doit afficher
      // l'état d'attente au lieu d'un écran vide.
      await page.unroute("**/api/auth/whoami");
      await page.route("**/api/auth/whoami", async (route) => {
        await new Promise((r) => setTimeout(r, 1200));
        await route.fallback();
      });
      await page.getByRole("button", { name: "Réessayer" }).click();
      const busy = page.locator(".login__busy");
      await busy.waitFor({ timeout: 5_000 });
      assert.equal(await busy.textContent(), "Vérification de la session…");
      assert.equal(await page.getByRole("alert").count(), 0);

      await page.getByRole("heading", { name: "Atelier", level: 1 }).waitFor({ timeout: 30_000 });
      assert.equal(await page.locator(".login__busy").count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("refuse une session que le navigateur n'a pas enregistrée", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?classroom=1",
      readySelector: ".login-cl__input",
      beforeGoto: async (target) => {
        // Aucun cookie : whoami répond réellement 401 → écran de login.
        await target.context().clearCookies();
      },
    });
    try {
      const input = page.locator(".login-cl__input");
      await input.waitFor({ timeout: 20_000 });
      assert.equal(await page.getByRole("heading", { name: "Atelier" }).count(), 0);

      // Le serveur accepte le token mais le cookie n'est pas posé (Secure sur
      // HTTP) : l'UI doit recouper avec whoami et rester déconnectée.
      await page.route("**/api/auth/login", (route) => json(route, { ok: true }));
      await input.fill("jeton-qui-ne-sera-pas-stocke");
      await page.getByRole("button", { name: "Se connecter" }).click();

      const err = page.locator(".login-cl__err");
      await err.waitFor({ timeout: 20_000 });
      assert.match(await err.innerText(), /Session non enregistrée \(cookie Secure\)/);
      assert.match(await err.innerText(), /COUNCIL_COOKIE_SECURE=false/);
      assert.equal(await page.getByRole("heading", { name: "Atelier" }).count(), 0);
      assert.equal(await input.count(), 1);
    } finally {
      await ctx.close();
    }
  });

  // HORS LOT L6 (lignes 1114-1136, non assignées) : la passerelle d'auth de la
  // route normale et la preview ?v3=monolith n'étaient couvertes par rien.
  it("bloque le cockpit sur un whoami en erreur puis sur l'absence de session", async () => {
    const { ctx, page } = await harness.newPage({
      readySelector: "[role=alert]",
      beforeGoto: async (target) => {
        await target.route("**/api/auth/whoami", (route) =>
          json(route, { error: "backend indisponible" }, 502));
      },
    });
    try {
      const alert = page.getByRole("alert");
      await alert.waitFor({ timeout: 20_000 });
      assert.match(await alert.innerText(), /Impossible de vérifier votre connexion/);
      assert.equal(await page.locator(".bclaude__top").count(), 0);
      assert.equal(await page.locator(".login-cl__input").count(), 0);

      // Le réessai relance whoami : la session réelle du harnais monte le cockpit.
      await page.unroute("**/api/auth/whoami");
      await page.getByRole("button", { name: "Réessayer" }).click();
      await page.locator(".bclaude__top").waitFor({ timeout: 30_000 });

    } finally {
      await ctx.close();
    }
  });

  it("renvoie au login quand aucune session n'est présente", async () => {
    // Page distincte : un `reload()` remettrait `globalThis.__coverage__` à zéro.
    const { ctx, page } = await harness.newPage({
      readySelector: ".login-cl__input",
      beforeGoto: async (target) => { await target.context().clearCookies(); },
    });
    try {
      // Sans cookie, whoami répond réellement 401 : écran de login, jamais le cockpit.
      await page.locator(".login-cl__input").waitFor({ timeout: 20_000 });
      assert.equal(await page.locator(".bclaude__top").count(), 0);
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Se connecter" }).isDisabled(), true);
    } finally {
      await ctx.close();
    }
  });

  it("rend la preview ?v3=monolith non interactive", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?v3=monolith",
      readySelector: '[data-testid="v3-monolith-preview"]',
    });
    try {
      const preview = page.locator('[data-testid="v3-monolith-preview"]');
      assert.equal(await preview.getAttribute("role"), "status");
      assert.match(await preview.innerText(), /Preview non interactive/);
      // `inert` est ce qui garantit qu'aucun contrôle n'y est atteignable.
      assert.equal(await preview.evaluate((node) => node.inert), true);
      // Ni cockpit, ni composeur : la preview ne branche aucun état live.
      assert.equal(await page.locator(".bclaude__top").count(), 0);
      assert.equal(await page.getByRole("textbox", { name: "Message au conseil" }).count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("refuse de sélectionner un agent en panne et distingue @Tous bascule de @Tous mention", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (target) => { await routeConnectors(target); },
    });
    try {
      const claudeChip = page.locator(".participants button", { hasText: "@Claude" });
      const codexChip = page.locator(".participants button", { hasText: "@Codex" });
      await claudeChip.waitFor({ timeout: 20_000 });
      // Au montage, seuls les connecteurs sains sont sélectionnés.
      await page.waitForFunction(
        () => document.querySelector('.participants button[aria-pressed="true"]') !== null,
        null,
        { timeout: 10_000 },
      );
      assert.equal(await claudeChip.getAttribute("aria-pressed"), "true");
      assert.equal(await codexChip.getAttribute("aria-pressed"), "false");
      assert.equal(await codexChip.isDisabled(), true);

      // « @Tous » en pastille est une BASCULE : tout étant déjà coché, il décoche.
      await page.locator(".participants .chip--all").click();
      await page.waitForFunction(
        () => document.querySelectorAll('.participants button[aria-pressed="true"]').length === 0,
        null,
        { timeout: 5_000 },
      );
      assert.equal(await claudeChip.getAttribute("aria-pressed"), "false");

      // La mention @ liste TOUS les agents, y compris ceux en panne : les
      // choisir doit être refusé explicitement, pas silencieusement ignoré.
      const textarea = page.getByRole("textbox", { name: "Message au conseil" });
      await textarea.fill("@");
      await page.locator(".composer__suggestion-item", { hasText: "@Codex" }).click();
      const toast = page.locator(".alerts .alert");
      await toast.first().waitFor({ timeout: 5_000 });
      assert.equal(
        await toast.first().textContent(),
        "Codex est indisponible et ne peut pas participer.",
      );
      assert.equal(await codexChip.getAttribute("aria-pressed"), "false");

      // « @Tous » en mention est une sélection STRICTE : elle ne décoche jamais.
      await textarea.fill("@");
      await page.locator(".composer__suggestion-item", { hasText: "@Tous" }).click();
      await page.waitForFunction(
        () => document.querySelector('.participants button[aria-pressed="true"]') !== null,
        null,
        { timeout: 5_000 },
      );
      assert.equal(await claudeChip.getAttribute("aria-pressed"), "true");
      assert.equal(await codexChip.getAttribute("aria-pressed"), "false");
    } finally {
      await ctx.close();
    }
  });

  it("mène un ordre de travail du refus de cible jusqu'au journal d'exécution", async () => {
    let socket = null;
    let conversationId;
    let generate = () => ({ ok: false, error: "non configuré" });
    let run = () => ({ ok: false, error: "non configuré" });
    let releaseLaunch;
    let launchGate = Promise.resolve();
    let abortGenerate = false;

    const plan = {
      ok: true,
      row: { id: "wo-1", status: "draft" },
      workOrder: {
        project_name: "demo",
        project_path: "/tmp/boby-lab-root/demo",
        goal: "corriger la régression du composeur",
        executor: "claude-code",
        tasks: ["reproduire", "corriger"],
        constraints: ["ne pas toucher safety/"],
        files_to_create: [],
        files_to_modify: ["src/web/components/Composer.tsx"],
        acceptance_criteria: ["tests verts"],
        risk_level: "low",
        requires_human_approval: true,
      },
    };

    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (target) => {
        const seeded = await target.request.post(`${harness.baseUrl}/api/conversations`, {
          data: { title: "Ordre de travail à vérifier", mode: "direct" },
        });
        assert.ok(seeded.ok());
        conversationId = (await seeded.json()).id;
        await target.addInitScript((id) => localStorage.setItem("boby.currentConversationId", id), conversationId);
        await routeConnectors(target);
        await target.route(SETTINGS_URL, (route) =>
          route.request().method() === "GET"
            ? json(route, settingsBody([ROOT_A]))
            : route.fallback());
        await target.route("**/api/projects", (route) =>
          route.request().method() === "GET" ? json(route, { projects: [] }) : route.fallback());
        await target.route("**/api/workorder", (route) => {
          const result = generate();
          return abortGenerate ? route.abort("failed") : json(route, result.row
            ? { ...result, row: { ...result.row, conversation_id: route.request().postDataJSON().conversationId } }
            : result);
        });
        await target.route("**/api/workorder/*/decision", (route) => json(route, { ok: true }));
        await target.route("**/api/executor/run", async (route) => {
          await launchGate;
          return json(route, run());
        });
        // Serveur WebSocket substitué : les trames émises ci-dessous ont la
        // forme exacte du protocole (src/web/lib/types.ts, ServerEvent).
        await target.routeWebSocket(/\/ws$/, (ws) => { socket = ws; });
      },
    });
    try {
      // 1) /wo sans projet ni contexte : la cible est vide, la génération doit
      //    être refusée AVANT tout appel réseau, et la vue basculer sur le panneau.
      // La discussion affichée est chargée avant que sa commande soit saisie.
      const loaded = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/conversations/${conversationId}` && response.ok());
      await page.getByText("Ordre de travail à vérifier", { exact: true }).first().click();
      await loaded;
      const textarea = page.getByRole("textbox", { name: "Message au conseil" });
      await textarea.fill("/wo codex");
      await textarea.press("Enter");
      const panel = page.getByRole("dialog", { name: "Ordres de travail" });
      await panel.waitFor({ timeout: 20_000 });
      const toast = page.locator(".alerts .alert");
      await toast.first().waitFor({ timeout: 10_000 });
      assert.equal(
        await toast.first().textContent(),
        "Dossier projet cible requis avant de générer.",
      );
      assert.match(await panel.innerText(), /Dossier projet cible requis avant de générer\./);

      // 2) Cible renseignée mais plan refusé par le serveur : l'erreur brute
      //    doit remonter, pas un « échec » générique.
      await panel.getByRole("textbox").first().fill("/tmp/boby-lab-root/demo");
      generate = () => ({ ok: false, error: "plan refusé par le validateur" });
      const generateButton = panel.getByRole("button", { name: "Générer l'ordre de travail" });
      await generateButton.click();
      await waitForText(page, "plan refusé par le validateur");

      // 3) Refus muet (ni `errors` ni `error`) : l'UI fabrique un motif lisible
      //    plutôt que d'afficher une liste vide.
      generate = () => ({ ok: false });
      await generateButton.click();
      await waitForText(page, "Échec réseau pendant la génération.");

      // 4) Liste d'erreurs structurée : le premier motif est affiché.
      generate = () => ({ ok: false, errors: ["validation structurée refusée"] });
      await generateButton.click();
      await waitForText(page, "validation structurée refusée");

      // 5) Liste d'erreurs VIDE : le toast ne doit pas rester muet non plus.
      generate = () => ({ ok: false, errors: [] });
      await generateButton.click();
      await waitForText(page, "Work order non généré — voir le panneau.");

      // 6) Réseau coupé pendant la génération : message dédié, pas de plantage.
      abortGenerate = true;
      await generateButton.click();
      await waitForText(page, "Génération indisponible");
      abortGenerate = false;

      // 6) Plan valide : la carte d'ordre de travail apparaît et devient approuvable.
      generate = () => plan;
      await generateButton.click();
      await page.getByText("corriger la régression du composeur").waitFor({ timeout: 10_000 });
      await panel.getByRole("button", { name: /Approuver/ }).click();
      const launch = panel.getByRole("button", { name: /Lancer Claude Code/ });
      await launch.waitFor({ timeout: 10_000 });

      // 7) Lancement refusé par le serveur : le motif exact est affiché.
      run = () => ({ ok: false, error: "cage Docker indisponible" });
      await launch.click();
      const refusal = panel.getByRole("alert");
      await refusal.waitFor({ timeout: 10_000 });
      assert.match(await refusal.innerText(), /Lancement refusé : cage Docker indisponible/);

      // 8) Refus muet du lancement : motif par défaut, jamais « undefined ».
      run = () => ({ ok: false });
      await panel.getByRole("button", { name: /Réessayer Claude Code/ }).click();
      await waitForText(page, "Échec du lancement de l'executor.");

      // 9) Réponse incomplète (ok sans run) : traitée comme un échec explicite,
      //    jamais comme un succès silencieux.
      run = () => ({ ok: true });
      await panel.getByRole("button", { name: /Réessayer Claude Code/ }).click();
      await waitForText(page, "Réponse de lancement incomplète");

      // 10) Lancement accepté mais lent : la console s'ouvre AVANT que le
      //     serveur ait répondu, et les trames reçues entre-temps doivent
      //     l'alimenter — c'est l'identifiant porté par la trame qui fait foi
      //     tant que la réponse HTTP n'est pas revenue.
      run = () => ({ ok: true, run: { id: "run-42", executor: "claude-code", project_path: "/tmp/boby-lab-root/demo" } });
      launchGate = new Promise((resolve) => { releaseLaunch = resolve; });
      let runResponded = page.waitForResponse((r) => r.url().includes("/api/executor/run"));
      await panel.getByRole("button", { name: /Réessayer Claude Code/ }).click();
      await page.locator(".logbox-wrapper").waitFor({ timeout: 10_000 });
      assert.match(await panel.innerText(), /queued/i);

      assert.ok(socket, "le client n'a pas ouvert de WebSocket");
      socket.send(JSON.stringify({
        type: "executor.log", workOrderId: "wo-1", runId: "run-42", stream: "stdout", line: "npm test — 42 tests OK",
      }));
      await page.getByText("npm test — 42 tests OK").waitFor({ timeout: 10_000 });
      socket.send(JSON.stringify({
        type: "executor.log", workOrderId: "wo-1", runId: "run-42", stream: "stderr", line: "warning: cache froid",
      }));
      await page.getByText("warning: cache froid").waitFor({ timeout: 10_000 });

      socket.send(JSON.stringify({
        type: "executor.status", workOrderId: "wo-1", runId: "run-42", status: "running", exitCode: null,
      }));
      await page.waitForFunction(
        () => document.querySelector(".logbox-wrapper .wo-status")?.textContent?.trim() === "running",
        null,
        { timeout: 10_000 },
      );
      // Le changement d'état ne doit pas effacer les lignes déjà reçues.
      assert.match(await panel.innerText(), /npm test — 42 tests OK/);

      // La réponse HTTP tardive complète l'état sans écraser ce que les trames
      // ont déjà écrit : ni les logs, ni le statut « running ».
      releaseLaunch();
      await runResponded;
      assert.equal(
        await page.locator(".logbox-wrapper .wo-status").textContent(),
        "running",
      );
      assert.match(await panel.innerText(), /npm test — 42 tests OK/);

      // Une génération crée un nouvel ordre indépendant. La réponse d’un lancement
      // encore en vol doit s’attacher exclusivement à l’ordre qui l’a demandé.
      generate = () => ({ ...plan, row: { ...plan.row, id: "wo-2" } });
      await generateButton.click();
      await page.locator(".logbox-wrapper").waitFor({ state: "detached" });
      await panel.getByRole("button", { name: /Approuver/ }).click();
      run = () => ({ ok: true, run: { id: "run-77", executor: "claude-code", project_path: "/tmp/boby-lab-root/demo" } });
      launchGate = new Promise((resolve) => { releaseLaunch = resolve; });
      runResponded = page.waitForResponse((r) => r.url().includes("/api/executor/run"));
      await panel.getByRole("button", { name: /Lancer Claude Code/ }).click();
      await page.locator(".logbox-wrapper").waitFor();
      assert.equal(await generateButton.isDisabled(), true);
      socket.send(JSON.stringify({ type: "executor.status", workOrderId: "wo-2", runId: "run-77", status: "running", exitCode: null }));
      await panel.locator(".logbox-wrapper .wo-status").filter({ hasText: /^running$/ }).waitFor();
      releaseLaunch();
      await runResponded;
      assert.doesNotMatch(await panel.innerText(), /npm test — 42 tests OK/);
      generate = () => ({ ...plan, row: { ...plan.row, id: "wo-3" } });
      await generateButton.click();
      await page.locator(".logbox-wrapper").waitFor({ state: "detached" });
      await panel.getByRole("button", { name: /Approuver/ }).waitFor();
      assert.doesNotMatch(await panel.innerText(), /npm test — 42 tests OK/);
    } finally {
      await ctx.close();
    }
  });

  it("teste les connecteurs et tient l'allowlist de l'exécutant, refus compris", async () => {
    let addRoute = (route) => json(route, { ok: false, error: "chemin hors périmètre" });
    let removeRoute = (route) => json(route, { ok: false, error: "racine verrouillée" });

    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await routeConnectors(target);
        await target.route("**/api/connectors/codex/connection", (route) => json(route, {
          ok: true, account: null, phase: "idle", machine: "Serveur Boby", model: "gpt-6-astra", effort: "high", connection_generation: "fixture-generation",
        }));
        await target.route(SETTINGS_URL, (route) =>
          route.request().method() === "GET"
            ? json(route, settingsBody([ROOT_A, ROOT_B]))
            : route.fallback());
        await target.route("**/api/settings/allowed-root", (route) => {
          const method = route.request().method();
          if (method === "POST") return addRoute(route);
          if (method === "DELETE") return removeRoute(route);
          return route.fallback();
        });
      },
    });
    try {
      await goTo(page, "Réglages");
      const settings = page.getByRole("region", { name: "Réglages" });
      await settings.waitFor({ timeout: 20_000 });

      // « Tester tous les connecteurs » relit réellement /api/connectors et
      // résume l'état mesuré (1 sain, 1 en panne), sans l'inventer.
      await settings.getByRole("button", { name: "Tester tous les connecteurs" }).click();
      const summary = settings.getByRole("status").filter({ hasText: /Résultat du test/ });
      await summary.waitFor({ timeout: 10_000 });
      assert.match(await summary.innerText(), /1 répond · 1 ne répond pas · 0 pas encore vérifiée/);

      await settings.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      const removeButton = settings.getByRole("button", {
        name: `Retirer ${ROOT_A} des dossiers autorisés`,
      });
      const feedback = settings.getByRole("alert");

      // Refus motivé : le message du serveur est affiché tel quel.
      await removeButton.click();
      await feedback.waitFor({ timeout: 10_000 });
      assert.match(await feedback.innerText(), /racine verrouillée/);
      assert.equal(await removeButton.count(), 1);

      // Refus muet avec code HTTP : le code remplace le message manquant.
      removeRoute = (route) => json(route, { ok: false }, 400);
      await removeButton.click();
      await waitForText(page, "Retrait refusé (HTTP 400)");

      // Charge utile non conforme (tableau au lieu d'objet) : refus lisible,
      // sans code HTTP inventé, et surtout sans plantage.
      removeRoute = (route) => raw(route, "[]");
      await removeButton.click();
      await page.waitForFunction(
        () => [...document.querySelectorAll('[role="alert"]')]
          .some((n) => n.textContent.trim() === "Retrait refusé"),
        null,
        { timeout: 10_000 },
      );
      assert.equal(await removeButton.count(), 1);

      // Retrait accepté : la liste renvoyée par le serveur fait autorité et le
      // retrait est tracé dans les alertes.
      removeRoute = (route) => json(route, { ok: true, allowedRoots: [ROOT_B] });
      await removeButton.click();
      await waitForText(page, `Dossier retiré de l'allowlist : ${ROOT_A}`);
      assert.equal(await removeButton.count(), 0);
      assert.equal(
        await settings.getByRole("button", { name: `Retirer ${ROOT_B} des dossiers autorisés` }).count(),
        1,
      );

      const rootInput = settings.getByRole("textbox", {
        name: "Chemin d'un dossier à autoriser pour l'exécutant",
      });
      const addButton = settings.getByRole("button", { name: "Ajouter ce dossier" });

      // Mêmes trois formes de refus côté ajout.
      await rootInput.fill("/etc");
      await addButton.click();
      await waitForText(page, "chemin hors périmètre");
      assert.equal(await rootInput.inputValue(), "/etc");

      addRoute = (route) => json(route, { ok: false }, 400);
      await addButton.click();
      await waitForText(page, "Ajout refusé (HTTP 400)");

      addRoute = (route) => raw(route, "[]");
      await addButton.click();
      await page.waitForFunction(
        () => [...document.querySelectorAll('[role="alert"]')]
          .some((n) => n.textContent.trim() === "Ajout refusé"),
        null,
        { timeout: 10_000 },
      );

      // Ajout accepté : la liste du serveur fait autorité, le champ est vidé.
      addRoute = (route) => json(route, { ok: true, allowedRoots: [ROOT_B, "/tmp/boby-lab-root/projet-b"] });
      await rootInput.fill("/tmp/boby-lab-root/projet-b");
      await addButton.click();
      await settings.getByRole("button", {
        name: "Retirer /tmp/boby-lab-root/projet-b des dossiers autorisés",
      }).waitFor({ timeout: 10_000 });
      assert.equal(await rootInput.inputValue(), "");
    } finally {
      await ctx.close();
    }
  });

  it("autorise un dossier même quand les réglages n'ont jamais pu être chargés", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await routeConnectors(target);
        // /api/settings injoignable : `settings` reste null pour toute la session.
        await target.route(SETTINGS_URL, (route) =>
          route.request().method() === "GET" ? route.abort("failed") : route.fallback());
        await target.route("**/api/settings/allowed-root", (route) =>
          route.request().method() === "POST"
            ? json(route, { ok: true, allowedRoots: ["/tmp/boby-lab-root/urgence"] })
            : route.fallback());
      },
    });
    try {
      await goTo(page, "Réglages");
      const settings = page.getByRole("region", { name: "Réglages" });
      await settings.waitFor({ timeout: 20_000 });
      await settings.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      assert.match(await settings.innerText(), /Aucun dossier autorisé pour l'instant\./);

      await settings.getByRole("textbox", {
        name: "Chemin d'un dossier à autoriser pour l'exécutant",
      }).fill("/tmp/boby-lab-root/urgence");
      await settings.getByRole("button", { name: "Ajouter ce dossier" }).click();

      // Le serveur a accepté : l'UI le dit. Mais elle n'invente PAS une liste
      // qu'elle n'a jamais reçue — l'allowlist reste vide à l'écran.
      await waitForText(page, "Dossier autorisé.");
      await settings.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      assert.match(await settings.innerText(), /Aucun dossier autorisé pour l'instant\./);
      assert.equal(
        await settings.getByRole("button", { name: /^Retirer / }).count(),
        0,
      );
    } finally {
      await ctx.close();
    }
  });

  it("ouvre les connecteurs et une mission distante depuis le Studio", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await routeConnectors(target);
        await target.route(/\/api\/engine\/runs\?scope=active/, (route) => json(route, {
          ok: true,
          runs: [{
            id: "run-distant",
            conversation_id: "conv-distante",
            project_id: null,
            goal: "auditer boby sur un clone isolé",
            status: "executing",
            phase: "execute",
            patch_proposal_id: null,
            confirm_id: null,
            test_mode: false,
            error: null,
            created_at: new Date().toISOString(),
            finished_at: null,
          }],
        }));
        await target.route("**/api/conversations/conv-distante", (route) => json(route, {
          conversation: { id: "conv-distante" },
          messages: [{
            id: "m-1",
            conversation_id: "conv-distante",
            role: "assistant",
            author_id: "claude",
            author_name: "Claude",
            tier: 1,
            round: 0,
            content: "Rapport de la mission distante.\n\n```\ncommande hors langage\n```\n\n```js\nconst actif = true;\n```",
            status: "done",
            meta: {},
            thinking: null,
            created_at: new Date().toISOString(),
          }],
        }));
      },
    });
    try {
      await goTo(page, "Studio");
      await page.getByRole("heading", { name: "Studio de mission", level: 1 }).waitFor({ timeout: 20_000 });

      // L'onglet Outils renvoie vers l'administration des connecteurs.
      await page.getByRole("button", { name: /^Outils Activer/ }).click();
      await page.getByRole("button", { name: "Gérer les connexions" }).click();
      await page.getByRole("heading", { name: "Services branchés" }).waitFor({ timeout: 20_000 });
      assert.equal(await page.getByRole("heading", { name: "Studio de mission" }).count(), 0);

      // Une mission en cours dans une AUTRE conversation s'ouvre depuis le Studio.
      await goTo(page, "Studio");
      await page.getByRole("button", { name: /^Missions Planifier/ }).click();
      await page.getByText("auditer boby sur un clone isolé").waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "Ouvrir", exact: true }).click();

      await goTo(page, "Discussions");
      await page.getByText("Rapport de la mission distante.").waitFor({ timeout: 20_000 });
      const codeBlocks = page.locator(".codeblock");
      assert.equal(await codeBlocks.count(), 2);
      assert.equal((await codeBlocks.nth(0).locator(".codeblock__lang").innerText()).toLowerCase(), "code");
      assert.match(await codeBlocks.nth(0).locator(".codeblock__pre").innerText(), /commande hors langage/);
      assert.equal((await codeBlocks.nth(1).locator(".codeblock__lang").innerText()).toLowerCase(), "js");
    } finally {
      await ctx.close();
    }
  });

  it("coquille historique : tiroir de réglages et budget quotidien", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (target) => { await routeConnectors(target); },
    });
    try {
      // Le tiroir de réglages de la coquille historique est un vrai dialogue
      // modal, branché sur la conversation courante.
      await page.getByRole("button", { name: "Paramètres", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Réglages" });
      await drawer.waitFor({ timeout: 20_000 });
      assert.equal(await drawer.getAttribute("aria-modal"), "true");
      await drawer.getByRole("button", { name: "Fermer les réglages" }).click();
      assert.equal(await drawer.count(), 0);

      // Budget quotidien : valeur par défaut 5,00 $ tant que le serveur n'en a pas reçu d'autre.
      assert.equal(await page.evaluate(() => fetch("/api/usage/costs").then((r) => r.json()).then((j) => j.dailyBudgetUsd)), 5);
      const budgetButton = page.getByRole("button", { name: "Modifier la limite de budget quotidien" });
      await budgetButton.click();
      const dialog = page.getByRole("dialog", { name: "Budget quotidien" });
      await dialog.waitFor({ timeout: 10_000 });
      const amount = dialog.getByRole("spinbutton");
      assert.equal(await amount.inputValue(), "5");

      // Le piège de focus boucle réellement dans les deux sens, puis Escape
      // ferme le dialogue et rend le focus au bouton qui l'avait ouvert.
      await amount.focus();
      await page.keyboard.press("Shift+Tab");
      const save = dialog.getByRole("button", { name: "Enregistrer" });
      assert.equal(await save.evaluate((element) => element === document.activeElement), true);
      await page.keyboard.press("Tab");
      assert.equal(await amount.evaluate((element) => element === document.activeElement), true);
      await page.keyboard.press("Escape");
      assert.equal(await dialog.count(), 0);
      assert.equal(await budgetButton.evaluate((element) => element === document.activeElement), true);
      assert.equal(await page.evaluate(() => fetch("/api/usage/costs").then((r) => r.json()).then((j) => j.dailyBudgetUsd)), 5);

      // Une valeur non positive laisse « Enregistrer » désactivé.
      await budgetButton.click();
      await dialog.waitFor({ timeout: 10_000 });
      await amount.fill("0");
      assert.equal(await dialog.getByRole("button", { name: "Enregistrer" }).isDisabled(), true);

      // Une valeur valide est persistée et relue à la réouverture.
      await amount.fill("7.25");
      await dialog.getByRole("button", { name: "Enregistrer" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(() => fetch("/api/usage/costs").then((r) => r.json()).then((j) => j.dailyBudgetUsd === 7.25));
      await budgetButton.click();
      await dialog.waitFor({ timeout: 10_000 });
      await page.waitForFunction(() => document.querySelector('[role="dialog"] input[type="number"]')?.value === "7.25");
    } finally {
      await ctx.close();
    }
  });
});
