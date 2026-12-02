// LOT 7 — UI des connecteurs : catalogue, administration, conseil, réglages,
// panneau MCP.
//
// Isolation : instance laboratoire (SQLite jetable, coffre dédié). AUCUN
// fournisseur réel n'est contacté et aucune clé réelle n'est employée : toutes
// les routes /api exercées ici sont interceptées par Playwright et le catalogue
// est une fixture locale explicitement nommée « Démo ». Les réponses simulées
// ne prouvent donc rien du backend — elles ne servent qu'à observer ce que
// l'UI fait d'une réponse donnée.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8860 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function mockShell(p) {
  await p.route("**/api/projects", (route) =>
    route.request().method() === "GET" ? json(route, { projects: [] }) : route.continue());
  await p.route("**/api/conversations**", (route) =>
    route.request().method() === "GET" ? json(route, { conversations: [] }) : route.continue());
}

function conv(id, title) {
  return {
    id,
    title,
    mode: "direct",
    context_path: null,
    project_id: null,
    created_at: "2026-08-15T12:00:00.000Z",
    updated_at: "2026-08-15T12:00:00.000Z",
  };
}

async function mockConversation(p) {
  await p.route("**/api/projects", (route) =>
    route.request().method() === "GET" ? json(route, { projects: [] }) : route.continue());
  await p.route("**/api/conversations**", (route) => {
    const url = route.request().url();
    if (route.request().method() !== "GET") return route.continue();
    if (/\/api\/conversations\/?(\?|$)/.test(url)) {
      return json(route, { conversations: [conv("conv-a", "ConvAlpha")] });
    }
    if (url.includes("/api/conversations/conv-a")) {
      return json(route, { conversation: conv("conv-a", "ConvAlpha"), messages: [] });
    }
    return route.continue();
  });
}

/** Entrée de catalogue factice : rien de ce champ ne désigne un service réel. */
function entry(overrides) {
  return {
    id: "demo",
    name: "Démo",
    description: "Fixture locale du laboratoire.",
    category: "dev",
    auth_type: "native",
    tools_preview: ["demo.ping"],
    free_tier: false,
    status: "not_installed",
    ...overrides,
  };
}

async function openCatalogue(page) {
  const library = page.getByRole("button", { name: "Bibliothèque", exact: true });
  if (await library.count()) await library.click();
  await goTo(page, "Catalogue");
  await page.getByRole("heading", { name: "Catalogue de connecteurs" }).waitFor({ timeout: 20_000 });
}

async function openConnectors(page) {
  await goTo(page, "Connecteurs");
  await page.getByRole("heading", { name: "Services branchés" }).waitFor({ timeout: 20_000 });
}

async function openSettingsPage(page) {
  await goTo(page, "Réglages");
  await page.getByRole("heading", { name: "Réglages" }).waitFor({ timeout: 20_000 });
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
}

describe("lot7 — catalogue de connecteurs", () => {
  it("distingue un catalogue vide d'une liste illisible et d'une panne réseau", async () => {
    // 1) Catalogue réellement vide : état explicite, pas d'erreur.
    const empty = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/connectors/marketplace", (route) => json(route, { ok: true, marketplace: [] }));
      },
    });
    try {
      await openCatalogue(empty.page);
      await empty.page.getByRole("status").filter({ hasText: "Catalogue vide." }).waitFor({ timeout: 20_000 });
      assert.equal(await empty.page.locator('.connectors-marketplace [role="alert"]').count(), 0);
    } finally {
      await empty.ctx.close();
    }

    // 2) Réponse illisible SANS champ `error` : l'UI fournit son propre libellé
    // au lieu d'afficher un catalogue vide mensonger.
    const broken = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/connectors/marketplace", (route) =>
          json(route, { ok: true, marketplace: "pas-un-tableau" }));
      },
    });
    try {
      await openCatalogue(broken.page);
      const alert = broken.page.locator('.connectors-marketplace [role="alert"]').first();
      await alert.waitFor({ timeout: 20_000 });
      assert.match(await alert.innerText(), /liste marketplace indisponible/);
      assert.equal(await broken.page.getByText("Catalogue vide.").count(), 0);
    } finally {
      await broken.ctx.close();
    }

    // 3) Panne réseau : le message d'erreur du navigateur est remonté tel quel,
    // jamais transformé en catalogue vide.
    const offline = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/connectors/marketplace", (route) => route.abort("failed"));
      },
    });
    try {
      await openCatalogue(offline.page);
      const alert = offline.page.locator('.connectors-marketplace [role="alert"]').first();
      await alert.waitFor({ timeout: 20_000 });
      assert.ok((await alert.innerText()).length > 0);
      assert.equal(await offline.page.getByText("Catalogue vide.").count(), 0);
    } finally {
      await offline.ctx.close();
    }
  });

  it("n'annonce « vérifié » un connecteur natif que sur un statut ready", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/connectors/marketplace", (route) => json(route, {
          ok: true,
          marketplace: [
            entry({ id: "demo-ready", name: "Démo Native Prête", status: "ready" }),
            entry({ id: "demo-pending", name: "Démo Native Attente", status: "pending", connectable: true }),
            entry({ id: "demo-absent", name: "Démo Native Absente", status: "not_installed", connectable: true }),
          ],
        }));
      },
    });
    try {
      await openCatalogue(page);
      const modal = page.getByRole("dialog");

      await page.getByRole("heading", { name: "Démo Native Prête" }).click();
      await modal.waitFor({ timeout: 20_000 });
      assert.match(await modal.innerText(), /Natif vérifié/);
      // READY : et seulement READY, pas d'avertissement de sonde manquante.
      assert.equal(await modal.getByText("Pas de sonde fournisseur vérifiée").count(), 0);
      await modal.getByRole("button", { name: "Annuler" }).click();
      await modal.waitFor({ state: "detached", timeout: 20_000 });

      await page.getByRole("heading", { name: "Démo Native Attente" }).click();
      await modal.waitFor({ timeout: 20_000 });
      const pendingText = await modal.innerText();
      assert.match(pendingText, /En attente/);
      assert.doesNotMatch(pendingText, /Natif vérifié/);
      assert.match(pendingText, /Pas de sonde fournisseur vérifiée — ce n'est pas READY\./);
      await modal.getByRole("button", { name: "Fermer" }).click();
      await modal.waitFor({ state: "detached", timeout: 20_000 });

      await page.getByRole("heading", { name: "Démo Native Absente" }).click();
      await modal.waitFor({ timeout: 20_000 });
      const absentText = await modal.innerText();
      assert.match(absentText, /Natif non raccordé/);
      assert.match(absentText, /Pas de sonde fournisseur vérifiée/);
    } finally {
      await ctx.close();
    }
  });

  it("refuse de déclarer installé un connecteur qui ne découvre aucun outil", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/connectors/marketplace", (route) => json(route, {
          ok: true,
          marketplace: [
            entry({
              id: "demo-mcp",
              name: "Démo MCP", connectable: true,
              auth_type: "mcp_url",
              mcp_url: "https://mcp.example.invalid/mcp",
              mcp_transport: "http",
            }),
            entry({ id: "demo-key", name: "Démo Clé", connectable: true, auth_type: "api_key" }),
          ],
        }));
        await p.route("**/api/connectors/marketplace/install/demo-mcp", (route) =>
          json(route, { ok: true, tools_installed: 0, status: "pending" }));
        await p.route("**/api/connectors/marketplace/install/demo-key", (route) =>
          json(route, { ok: false }));
      },
    });
    try {
      await openCatalogue(page);
      const modal = page.getByRole("dialog");

      // Serveur MCP annoncé « pending » : même avec des outils comptés, l'UI
      // refuse de fermer la fiche et explique l'état réel.
      await page.getByRole("heading", { name: "Démo MCP" }).click();
      await modal.waitFor({ timeout: 20_000 });
      await modal.getByRole("button", { name: "Installer le serveur MCP" }).click();
      await modal
        .getByText("0 outil découvert — le connecteur reste PENDING. Vérifie l'endpoint MCP ou réessaie.")
        .waitFor({ timeout: 20_000 });
      assert.equal(await modal.count(), 1, "la fiche ne doit pas se fermer sur un échec");
      await modal.getByRole("button", { name: "Fermer" }).click();
      await modal.waitFor({ state: "detached", timeout: 20_000 });

      // Refus sans détail : l'UI met un libellé générique plutôt que rien.
      await page.getByRole("heading", { name: "Démo Clé" }).click();
      await modal.waitFor({ timeout: 20_000 });
      await modal.locator('input[type="password"]').fill("valeur-locale-factice");
      await modal.getByRole("button", { name: /Connecter Démo Clé/ }).click();
      await modal.getByText("échec de l'installation").waitFor({ timeout: 20_000 });
      assert.equal(await modal.count(), 1);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot7 — administration des connecteurs", () => {
  it("signale un registre d'outils injoignable sans masquer les serveurs MCP", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) =>
          route.request().method() === "GET" ? json(route, { servers: [] }) : route.continue());
        // Rejet de la promesse (pas une réponse d'erreur) : c'est la branche
        // `allSettled === "rejected"` du chargement.
        await p.route("**/api/tools/registry**", (route) => route.abort("failed"));
      },
    });
    try {
      await openConnectors(page);
      const alert = page.locator('.connectors-admin [role="alert"]').first();
      await alert.waitFor({ timeout: 20_000 });
      assert.match(await alert.innerText(), /Liste des clés API/);
      // La liste MCP, elle, a bien répondu : son état vide reste affiché.
      await page.getByText("Aucun service branché pour l'instant").waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });
});

describe("lot7 — réglages", () => {
  it("résume le test de tous les connecteurs, succès comme panne", async () => {
    let failConnectors = false;
    let geminiReady = false;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversation(p);
        await p.route("**/api/mcp/gateway/status**", (route) =>
          json(route, { ok: true, knownServers: [], servers: [] }));
        const connectorsResponse = (route) => {
          if (failConnectors) return route.abort("failed");
          return json(route, {
            tier2Enabled: false,
            connectors: [
              {
                id: "claude", displayName: "Claude", tier: 1, kind: "cli", experimental: false,
                requiresManualLogin: false, supportsGroupDebate: true, supportsStreaming: true,
                enabled: true, health: {
                  ok: true, available: true, authenticated: true,
                  inference_tested: true, failed: false, detail: "prêt",
                },
              },
              {
                id: "codex", displayName: "Codex", tier: 1, kind: "cli", experimental: false,
                requiresManualLogin: false, supportsGroupDebate: true, supportsStreaming: true,
                enabled: true, health: {
                  ok: false, available: true, authenticated: false,
                  inference_tested: true, failed: true, detail: "auth refusée",
                },
              },
              {
                id: "gemini", displayName: "Gemini", tier: 1, kind: "cli", experimental: false,
                requiresManualLogin: true, supportsGroupDebate: true, supportsStreaming: true,
                enabled: true, health: geminiReady ? {
                  ok: true, available: true, authenticated: true, inference_tested: true, failed: false, detail: "prêt",
                } : {
                  ok: false, available: true, authenticated: null,
                  inference_tested: false, failed: true, detail: "modèle invalide",
                },
              },
              {
                id: "kimi", displayName: "Kimi", tier: 1, kind: "cli", experimental: false,
                requiresManualLogin: false, supportsGroupDebate: true, supportsStreaming: false,
                enabled: true, health: {
                  ok: false, available: true, authenticated: true,
                  inference_tested: false, failed: false, detail: "inférence non testée",
                },
              },
            ],
          });
        };
        await p.route("**/api/connectors", connectorsResponse);
        await p.route("**/api/connectors/test", connectorsResponse);
      },
    });
    try {
      await openSettingsPage(page);
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "IA", exact: true }).click();
      const testAll = page.getByRole("button", { name: "Tester tous les connecteurs" });
      await testAll.click();
      await page.getByText("Résultat du test : 1 répond · 2 ne répondent pas · 1 pas encore vérifiée").waitFor({ timeout: 20_000 });
      for (const [agent, label] of [["Claude", "Répond"], ["Codex", "Non connectée"], ["Gemini", "Indisponible"], ["Kimi", "Pas encore vérifiée"]]) {
        const card = page.locator("div.rounded-xl").filter({ has: page.getByRole("button", { name: `Tester ${agent}`, exact: true }) });
        await card.getByText(label, { exact: true }).waitFor({ timeout: 20_000 });
      }

      geminiReady = true;
      await testAll.click();
      await page.getByText("Résultat du test : 2 répondent · 1 ne répond pas · 1 pas encore vérifiée").waitFor();

      // Panne du rechargement : le résumé dit l'échec, il ne garde pas le
      // chiffre précédent (qui serait périmé et donc mensonger).
      failConnectors = true;
      await testAll.click();
      await page.getByText(/Résultat du test : Test impossible :/).waitFor({ timeout: 20_000 });
      assert.equal(
        await page.getByText("Résultat du test : 2 répondent · 1 ne répond pas · 1 pas encore vérifiée").count(),
        0,
      );
    } finally {
      await ctx.close();
    }
  });

  it("rend les réglages en tiroir modal dans l'UI héritée", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-main",
      beforeGoto: async (p) => {
        await mockConversation(p);
        await p.route("**/api/mcp/gateway/status**", (route) =>
          json(route, { ok: true, knownServers: [], servers: [] }));
      },
    });
    try {
      await page.getByRole("button", { name: "Paramètres", exact: true }).first().click();
      const drawer = page.locator(".drawer");
      await drawer.waitFor({ timeout: 20_000 });
      // Hors page pleine : c'est une boîte de dialogue modale, pas une région.
      assert.equal(await drawer.getAttribute("role"), "dialog");
      assert.equal(await drawer.getAttribute("aria-modal"), "true");
      assert.equal(await drawer.evaluate((el) => el.classList.contains("drawer--page")), false);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot7 — panneau MCP", () => {
  it("rejoue le statut MCP après une panne réseau", async () => {
    let statusCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversation(p);
        await p.route("**/api/mcp/gateway/status**", (route) => {
          statusCall += 1;
          if (statusCall === 1) return route.abort("failed");
          return json(route, { ok: true, knownServers: [], servers: [] });
        });
      },
    });
    try {
      await openSettingsPage(page);
      await page.locator(".mcp-panel--error").waitFor({ timeout: 20_000 });
      // Le rejeu passe par l'action mémorisée au moment de l'échec.
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await page.getByText("Aucun serveur connu pour cette conversation.").waitFor({ timeout: 20_000 });
      assert.equal(await page.locator(".mcp-panel--error").count(), 0);
      assert.ok(statusCall >= 2);
    } finally {
      await ctx.close();
    }
  });

  it("accorde le pluriel aux outils, remonte l'échec d'une mutation et signale le rechargement", async () => {
    let statusCall = 0;
    let stateCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversation(p);
        await p.route("**/api/mcp/gateway/status**", async (route) => {
          statusCall += 1;
          // 2e appel : rechargement qui échoue après une mutation acceptée.
          if (statusCall === 2) return route.abort("failed");
          // 3e appel : lent, pour observer l'indicateur « Actualisation… ».
          if (statusCall >= 3) await sleep(1_200);
          return json(route, {
            ok: true,
            knownServers: ["srv-demo"],
            servers: [{
              id: "srv-demo",
              connected: true,
              enabledForConv: true,
              grantedScopes: ["web:read"],
              tools: [
                { name: "srv-demo.search", description: "recherche", requiredScopes: ["web:read"] },
                { name: "srv-demo.fetch", description: "lecture", requiredScopes: ["web:read"] },
              ],
              call_state: "callable",
            }, {
              id: "srv-solo",
              connected: false,
              enabledForConv: false,
              grantedScopes: [],
              tools: [{ name: "srv-solo.ping", description: "sonde", requiredScopes: [] }],
              call_state: "callable",
            }],
          });
        });
        await p.route("**/api/mcp/gateway/state", async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          stateCall += 1;
          if (stateCall === 1) return route.abort("failed");
          return json(route, { ok: true });
        });
      },
    });
    try {
      await openSettingsPage(page);
      const panel = page.locator('[data-testid="mcp-panel"]');
      await panel.waitFor({ timeout: 20_000 });
      // Le décompte d'outils s'accorde : pluriel à deux, singulier à un.
      await panel.getByText("2 outils disponibles").waitFor({ timeout: 20_000 });
      await panel.getByText("1 outil disponible").waitFor({ timeout: 20_000 });

      const scope = panel.getByRole("checkbox", { name: /autorisation web:read/ });
      // 1) Panne réseau du POST : l'erreur est nommée et le rejeu est proposé.
      await scope.click();
      await panel.locator(".mcp-panel--error").waitFor({ timeout: 20_000 });
      assert.match(await panel.locator(".mcp-panel--error").innerText(), /modification de scope refusée/);

      // 2) POST accepté mais rechargement en panne : l'erreur vient du GET, et
      // le rejeu n'est plus une re-mutation mais un simple rechargement.
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await panel
        .locator(".mcp-panel--error")
        .filter({ hasNotText: "modification de scope refusée" })
        .waitFor({ timeout: 20_000 });

      // 3) Rejeu du rechargement : indicateur d'actualisation (et non de
      // modification), car aucune mutation n'est en cours.
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await panel.getByText("Actualisation…").waitFor({ timeout: 20_000 });
      assert.equal(await panel.getAttribute("data-mutating"), "0");
      await panel.getByText("2 outils disponibles").waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });
});
