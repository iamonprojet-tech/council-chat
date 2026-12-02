// LOT 3 — administration des connecteurs et panneau MCP, mocks locaux.
// Aucun provider, aucune clé, aucun appel sortant : toutes les routes /api
// exercées ici sont interceptées par Playwright.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { expert, goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8801 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function mockShell(p) {
  await p.route("**/api/projects", (route) =>
    route.request().method() === "GET" ? json(route, { projects: [] }) : route.continue());
  await p.route("**/api/conversations**", (route) =>
    route.request().method() === "GET" ? json(route, { conversations: [] }) : route.continue());
}

function mcpServer(overrides = {}) {
  return {
    id: "srv-alpha",
    name: "Serveur Alpha",
    transport: "http",
    endpoint: "https://mcp.example.com/mcp",
    install_status: "failed",
    tools_count: 0,
    last_error: "handshake refusé",
    adapter_error: "adaptateur indisponible",
    tools: [{ name: "alpha.search", description: "recherche" }],
    ...overrides,
  };
}

function legacyTools() {
  return [
    { id: "telegram.send", server_id: "telegram", description: "Envoyer un message", install_status: "pending" },
    { id: "github.issues", server_id: "github", description: "Lister les issues", install_status: "pending" },
  ];
}

/** Ouvre l'onglet Connecteurs et attend le rendu de l'admin. */
async function openConnectors(page) {
  await goTo(page, "Connecteurs");
  await page.getByRole("heading", { name: "Services branchés" }).waitFor({ timeout: 20_000 });
}

describe("lot3 — administration des connecteurs", () => {
  it("affiche les deux bannières d'erreur quand les listes échouent", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) => route.abort("failed"));
        await p.route("**/api/tools/registry**", (route) => json(route, { ok: true, tools: "pas-un-tableau" }));
      },
    });
    try {
      await openConnectors(page);
      const alerts = page.locator('[role="alert"]');
      await alerts.first().waitFor({ timeout: 20_000 });
      const text = await page.locator("body").innerText();
      assert.match(text, /Liste MCP/);
      assert.match(text, /Liste des clés API/);
    } finally {
      await ctx.close();
    }
  });

  it("rend compte de chaque issue du test, de l'actualisation et de la reconnexion MCP", async () => {
    let testCall = 0;
    let refreshCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) =>
          route.request().method() === "GET"
            ? json(route, { servers: [mcpServer()] })
            : route.continue());
        await p.route("**/api/tools/registry**", (route) => json(route, { tools: legacyTools() }));
        await p.route("**/api/mcp/external/servers/*/test", (route) => {
          testCall += 1;
          if (testCall === 1) return json(route, { ok: true, tools_count: 3, elapsed_ms: 1500 });
          if (testCall === 2) return json(route, { ok: true, tools_count: 0 });
          if (testCall === 3) return json(route, { ok: false, error: "test refusé" });
          if (testCall === 5) return json(route, { ok: true, tools_count: 2 });
          return route.abort("failed");
        });
        await p.route("**/api/mcp/external/servers/*/refresh-tools", (route) => {
          refreshCall += 1;
          if (refreshCall === 1) return json(route, { ok: false, error: "refresh refusé" });
          return route.abort("failed");
        });
      },
    });
    try {
      await openConnectors(page);
      const testBtn = page.getByRole("button", { name: "Test", exact: true });
      const refreshBtn = page.getByRole("button", { name: "Actualiser", exact: true });
      const reconnectBtn = page.getByRole("button", { name: "Reconnecter", exact: true });

      await testBtn.click();
      await page.getByText(/Test réussi : 3 outil\(s\) en 1\.5 s/).waitFor({ timeout: 20_000 });
      await testBtn.click();
      await page.getByText("Aucun outil trouvé : ce serveur n'est pas utilisable pour l'instant").waitFor({ timeout: 20_000 });
      await testBtn.click();
      await page.getByText(/Test du serveur srv-alpha/).waitFor({ timeout: 20_000 });
      await testBtn.click();
      await page.getByText(/Test du serveur srv-alpha/).waitFor({ timeout: 20_000 });
      await testBtn.click();
      await page.getByText("Test réussi : 2 outil(s)", { exact: true }).waitFor({ timeout: 20_000 });

      await refreshBtn.click();
      await page.getByText(/Actualisation de srv-alpha/).waitFor({ timeout: 20_000 });
      await refreshBtn.click();
      await page.getByText(/Actualisation de srv-alpha/).waitFor({ timeout: 20_000 });

      // Reconnexion : le test rejoué échoue en réseau → toast d'erreur.
      await reconnectBtn.click();
      await page.getByText(/Reconnexion de srv-alpha/).waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });

  it("masque READY et les outils pendant Actualiser, puis ne les restaure qu'après la sonde", async () => {
    let releaseRefresh;
    const refreshPending = new Promise((resolve) => { releaseRefresh = resolve; });
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) =>
          route.request().method() === "GET"
            ? json(route, { servers: [mcpServer({
                install_status: "ready",
                runtime_ready: true,
                tools_count: 1,
                last_seen: new Date().toISOString(),
                last_error: null,
                adapter_error: null,
              })] })
            : route.continue());
        await p.route("**/api/tools/registry**", (route) => json(route, { tools: [] }));
        await p.route("**/api/mcp/external/servers/*/refresh-tools", async (route) => {
          await refreshPending;
          return json(route, { ok: true, discovery: { tools_count: 1 } });
        });
      },
    });
    try {
      await openConnectors(page);
      const card = page.locator(".mcp-admin-card").filter({ hasText: "Serveur Alpha" });
      await card.getByRole("button", { name: /Afficher les outils/ }).click();
      await card.getByText("alpha.search", { exact: true }).waitFor();
      await card.getByRole("button", { name: "Actualiser", exact: true }).click();
      await card.getByText("Vérification en cours", { exact: true }).waitFor({ timeout: 5_000 });
      assert.equal(await card.getByText("Prêt", { exact: true }).count(), 0);
      assert.equal(await card.getByText("alpha.search", { exact: true }).count(), 0);
      releaseRefresh();
      await card.getByText("Prêt", { exact: true }).waitFor({ timeout: 20_000 });
      await card.getByText("alpha.search", { exact: true }).waitFor({ timeout: 20_000 });
    } finally {
      releaseRefresh?.();
      await ctx.close();
    }
  });

  it("reste fail-closed si la réconciliation GET échoue après une sonde réussie", async () => {
    let listCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) => {
          if (route.request().method() !== "GET") return route.continue();
          listCall += 1;
          if (listCall > 1) return route.abort("failed");
          return json(route, { servers: [mcpServer({
            install_status: "ready",
            runtime_ready: true,
            tools_count: 1,
            last_seen: new Date().toISOString(),
            last_error: null,
            adapter_error: null,
          })] });
        });
        await p.route("**/api/tools/registry**", (route) => json(route, { tools: [] }));
        await p.route("**/api/mcp/external/servers/*/refresh-tools", (route) =>
          json(route, { ok: true, discovery: { tools_count: 1 } }));
      },
    });
    try {
      await openConnectors(page);
      const card = page.locator(".mcp-admin-card").filter({ hasText: "Serveur Alpha" });
      await card.getByRole("button", { name: /Afficher les outils/ }).click();
      await card.getByText("alpha.search", { exact: true }).waitFor();

      await card.getByRole("button", { name: "Actualiser", exact: true }).click();
      await page.getByRole("alert").getByText(/Liste MCP/).waitFor({ timeout: 20_000 });
      await card.getByText("En attente", { exact: true }).waitFor({ timeout: 20_000 });

      assert.equal(await card.getByText("Prêt", { exact: true }).count(), 0);
      assert.equal(await card.getByText("alpha.search", { exact: true }).count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("Telegram affiche toujours le détail 401/404 et refuse un secret vide", async () => {
    let probeCall = 0;
    let credentialPosts = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) => json(route, { servers: [] }));
        await p.route("**/api/tools/registry**", (route) => json(route, {
          tools: [{
            id: "telegram.send",
            server_id: "telegram",
            description: "Envoyer un message",
            install_status: "pending",
            verified: false,
          }],
        }));
        await p.route("**/api/tools/test/telegram", (route) => {
          probeCall += 1;
          return probeCall === 1
            ? json(route, { ok: false, error: "session absente" }, 403)
            : json(route, { ok: false, error: "sonde Telegram absente" }, 404);
        });
        await p.route("**/api/tools/credentials", (route) => {
          credentialPosts += 1;
          return json(route, { ok: true });
        });
      },
    });
    try {
      await openConnectors(page);
      const card = page.locator(".bg-panel").filter({ hasText: "Telegram" }).last();
      await card.getByRole("button", { name: "Tester", exact: true }).click();
      await page.getByRole("status").getByText(/403 refusé.*session absente/).waitFor({ timeout: 20_000 });
      await card.getByRole("button", { name: "Tester", exact: true }).click();
      await page.getByRole("status").getByText(/404 introuvable.*sonde Telegram absente/).waitFor({ timeout: 20_000 });

      await card.getByRole("button", { name: "Configurer", exact: true }).click();
      await page.locator('input[data-field="bot_token"]').fill("   ");
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await page.getByRole("status").getByText(/Champ requis : Bot token Telegram/).waitFor({ timeout: 20_000 });
      assert.equal(credentialPosts, 0);
    } finally {
      await ctx.close();
    }
  });

  it("reconnecte un serveur MCP quand le test puis l'actualisation réussissent", async () => {
    let testCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) =>
          route.request().method() === "GET"
            ? json(route, { servers: [mcpServer()] })
            : route.continue());
        await p.route("**/api/tools/registry**", (route) => json(route, { tools: [] }));
        await p.route("**/api/mcp/external/servers/*/test", (route) => {
          testCall += 1;
          return testCall === 1
            ? json(route, { ok: true })
            : json(route, { ok: true, tools_count: 4 });
        });
        await p.route("**/api/mcp/external/servers/*/refresh-tools", (route) =>
          json(route, { ok: true, discovery: { tools_count: 4 } }));
      },
    });
    try {
      await openConnectors(page);
      const reconnectBtn = page.getByRole("button", { name: "Reconnecter", exact: true });
      await reconnectBtn.click();
      await page.getByText("Aucun outil trouvé : ce serveur n'est pas utilisable pour l'instant").waitFor({ timeout: 20_000 });
      await reconnectBtn.click();
      await page.getByText(/srv-alpha reconnecté : 4 outil\(s\)/).waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });

  it("déplie les outils, refuse une suppression serveur et rapporte l'échec réseau", async () => {
    let deleteCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) =>
          route.request().method() === "GET"
            ? json(route, { servers: [mcpServer({ install_status: "ready", tools_count: 1 })] })
            : route.continue());
        await p.route("**/api/tools/registry**", (route) => json(route, { tools: [] }));
        await p.route("**/api/mcp/external/servers/srv-alpha", (route) => {
          if (route.request().method() !== "DELETE") return route.continue();
          deleteCall += 1;
          return deleteCall === 1
            ? json(route, { ok: false, error: "suppression refusée" }, 409)
            : route.abort("failed");
        });
      },
    });
    try {
      await openConnectors(page);
      await page.getByRole("button", { name: /Afficher les outils de Serveur Alpha/ }).click();
      await page.getByText("alpha.search").waitFor({ timeout: 20_000 });

      for (let attempt = 0; attempt < 2; attempt += 1) {
        await page.getByRole("button", { name: "Supprimer le serveur Serveur Alpha" }).click();
        await page.getByRole("button", { name: "Supprimer", exact: true }).click();
        await page.getByText(/Suppression de srv-alpha/).waitFor({ timeout: 20_000 });
        await page.getByRole("button", { name: "Annuler", exact: true }).click();
      }
    } finally {
      await ctx.close();
    }
  });

  it("ouvre le dialogue d'ajout MCP et remonte l'échec du POST", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        let postCall = 0;
        await p.route("**/api/mcp/external/servers", (route) => {
          if (route.request().method() === "GET") return json(route, { servers: [] });
          postCall += 1;
          return postCall === 1
            ? json(route, { ok: false, error: "endpoint refusé par le serveur" }, 400)
            : route.abort("failed");
        });
        await p.route("**/api/tools/registry**", (route) => json(route, { tools: [] }));
      },
    });
    try {
      await openConnectors(page);
      await page.getByRole("button", { name: /Ajouter un premier service/ }).click();
      await page.getByPlaceholder("Facultatif : le nom du site par défaut").fill("Serveur test");
      await page.getByPlaceholder("https://mcp.example.com/mcp").fill("https://mcp.invalid/mcp");
      await page.getByPlaceholder("Laissez vide si l'adresse suffit").fill("secret-local");
      await page.getByRole("button", { name: "Ajouter", exact: true }).click();
      await page.getByRole("dialog").getByRole("alert").filter({ hasText: /endpoint refusé par le serveur/ }).waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "Ajouter", exact: true }).click();
      await page.getByRole("dialog").getByRole("alert").filter({ hasText: /Ajout du service|Failed to fetch|réseau|joindre/i }).waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "Annuler", exact: true }).click();
    } finally {
      await ctx.close();
    }
  });

  it("refuse un endpoint MCP non public sans appeler le serveur", async () => {
    let posted = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) => {
          if (route.request().method() === "GET") return json(route, { servers: [] });
          posted += 1;
          return json(route, { ok: true, server: mcpServer() });
        });
        await p.route("**/api/tools/registry**", (route) => json(route, { tools: [] }));
      },
    });
    try {
      await openConnectors(page);
      await page.getByRole("button", { name: /^Ajouter un (premier )?service$/ }).first().click();
      await page.getByPlaceholder("Facultatif : le nom du site par défaut").fill("Local interdit");
      await page.getByPlaceholder("https://mcp.example.com/mcp").fill("http://127.0.0.1:9/mcp");
      await page.getByRole("button", { name: "Ajouter", exact: true }).click();
      await page.locator('[role="alert"]').first().waitFor({ timeout: 20_000 });
      assert.equal(posted, 0);
    } finally {
      await ctx.close();
    }
  });

  it("enregistre, teste et révoque des identifiants hérités", async () => {
    let credentialCall = 0;
    let probeCall = 0;
    let revokeCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/mcp/external/servers", (route) =>
          route.request().method() === "GET" ? json(route, { servers: [] }) : route.continue());
        await p.route("**/api/tools/registry**", (route) => json(route, { tools: legacyTools() }));
        await p.route("**/api/tools/credentials", (route) => {
          if (route.request().method() === "DELETE") {
            revokeCall += 1;
            if (revokeCall === 1) return json(route, { ok: false, error: "révocation refusée" }, 409);
            if (revokeCall === 2) return route.abort("failed");
            return json(route, { ok: true, deleted: 1 });
          }
          credentialCall += 1;
          if (credentialCall === 1) return json(route, { ok: false, error: "clé refusée" }, 400);
          if (credentialCall === 2) return route.abort("failed");
          return json(route, { ok: true });
        });
        await p.route("**/api/tools/test/*", (route) => {
          probeCall += 1;
          if (probeCall === 1) return json(route, { ok: true, verified: true, detail: "sonde OK" });
          if (probeCall === 2) return json(route, { ok: true, verified: false, detail: "clé seule" });
          if (probeCall === 3) return json(route, { ok: false, detail: "sonde refusée" });
          if (probeCall === 4) return json(route, { ok: true, verified: true });
          if (probeCall === 5) return json(route, { ok: true, verified: false });
          if (probeCall === 6) return json(route, { ok: false });
          return route.abort("failed");
        });
      },
    });
    try {
      await openConnectors(page);
      await expert(page);
      await page.getByText("Réglé à l'installation").first().waitFor({ timeout: 20_000 });

      const probeBtn = page.getByRole("button", { name: "Tester", exact: true }).last();
      await probeBtn.click();
      await page.getByText("sonde OK").waitFor({ timeout: 20_000 });
      await probeBtn.click();
      await page.getByText(/Pas encore vérifié : clé seule/).waitFor({ timeout: 20_000 });
      await probeBtn.click();
      await page.getByText(/Erreur : sonde refusée/).waitFor({ timeout: 20_000 });
      await probeBtn.click();
      await page.getByText("Sonde fournisseur vérifiée").waitFor({ timeout: 20_000 });
      await probeBtn.click();
      await page.getByText(/Pas encore vérifié : clé enregistrée, mais aucun vrai test du service/).waitFor({ timeout: 20_000 });
      await probeBtn.click();
      await page.getByText(/Erreur : test échoué/).waitFor({ timeout: 20_000 });
      await probeBtn.click();
      await page.getByText(/Test telegram/).waitFor({ timeout: 20_000 });

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await page.getByRole("button", { name: "Configurer", exact: true }).last().click();
        await page.locator('input[data-field="bot_token"]').fill("123456:jeton-local");
        await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
        if (attempt < 2) {
          await page.getByText(/Enregistrement/).waitFor({ timeout: 20_000 });
          await page.getByRole("button", { name: "Annuler", exact: true }).click();
        } else {
          await page.getByText(/Identifiants enregistrés/).waitFor({ timeout: 20_000 });
        }
      }

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await page.getByRole("button", { name: /Révoquer/ }).first().click();
        await page.getByRole("button", { name: "Révoquer", exact: true }).last().click();
        if (attempt < 2) {
          await page.getByText(/Révocation telegram/).waitFor({ timeout: 20_000 });
          await page.getByRole("button", { name: "Annuler", exact: true }).click();
        } else {
          await page.getByText(/Identifiants supprimés/).waitFor({ timeout: 20_000 });
        }
      }
    } finally {
      await ctx.close();
    }
  });
});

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

async function openSettings(page) {
  await goTo(page, "Réglages");
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
  await page.locator('[data-conversation-id="conv-a"]').waitFor({ timeout: 20_000 });
}

describe("lot3 — panneau MCP", () => {
  it("affiche l'erreur HTTP du statut MCP puis rejoue la requête", async () => {
    let statusCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversation(p);
        await p.route("**/api/mcp/gateway/status**", (route) => {
          statusCall += 1;
          if (statusCall <= 2) return json(route, { ok: false, error: "indispo" }, 503);
          return json(route, { ok: true, knownServers: [], servers: [] });
        });
      },
    });
    try {
      await openSettings(page);
      await page.locator(".mcp-panel--error").waitFor({ timeout: 20_000 });
      const text = await page.locator("body").innerText();
      assert.match(text, /HTTP 503 — statut MCP indisponible/);
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await page.getByText(/HTTP 503 — statut MCP indisponible/).waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await page.getByText("Aucun serveur connu pour cette conversation.").waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });

  it("remonte l'échec réseau du statut MCP", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversation(p);
        await p.route("**/api/mcp/gateway/status**", (route) => route.abort("failed"));
      },
    });
    try {
      await openSettings(page);
      await page.locator(".mcp-panel--error").waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });

  it("refuse une modification de scope et propose le rejeu", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversation(p);
        await p.route("**/api/mcp/gateway/status**", (route) => json(route, {
          ok: true,
          knownServers: ["srv-scope"],
          servers: [{
            id: "srv-scope",
            connected: true,
            enabledForConv: true,
            grantedScopes: ["web:read"],
            tools: [{ name: "srv-scope.search", description: "s", requiredScopes: ["web:read"] }],
            call_state: "callable",
          }],
        }));
        await p.route("**/api/mcp/gateway/scopes", (route) =>
          route.request().method() === "POST"
            ? json(route, { ok: false, error: "scope refusé" }, 403)
            : route.continue());
      },
    });
    try {
      await openSettings(page);
      await page.getByText("srv-scope", { exact: true }).waitFor({ timeout: 20_000 });
      const boxes = page.locator('[data-testid="mcp-panel"] input[type=checkbox]');
      await boxes.last().click();
      await page.getByRole("button", { name: "Réessayer", exact: true }).waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });
});

describe("lot3 — réglages applicatifs", () => {
  it("édite le budget quotidien via le dialogue dédié", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => { await mockConversation(p); },
    });
    try {
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Budget", exact: true }).click();
      await page.getByRole("button", { name: "Modifier le budget quotidien" }).first().click();
      const input = page.locator('input[type="number"][inputmode="decimal"]');
      await input.waitFor({ timeout: 20_000 });
      await input.fill("");
      await page.getByRole("button", { name: "Enregistrer", exact: true }).waitFor({ timeout: 20_000 });
      await input.fill("12.5");
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await page.locator("footer.v2-sbar").getByText(/sur 12,50/).waitFor({ timeout: 20_000 });
      const costs = await page.request.get(harness.baseUrl + "/api/usage/costs");
      assert.equal((await costs.json()).dailyBudgetUsd, 12.5);
    } finally {
      await ctx.close();
    }
  });

  it("ajoute et retire un dossier autorisé, et rapporte les refus serveur", async () => {
    let addCall = 0;
    let removeCall = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversation(p);
        await p.route("**/api/settings", (route) =>
          route.request().method() === "GET"
            ? json(route, {
                tier2Enabled: false,
                allowedRoots: ["/tmp/boby-root-a"],
                autoVerify: true,
                port: 8801,
              })
            : route.continue());
        await p.route("**/api/settings/allowed-root", (route) => {
          if (route.request().method() === "DELETE") {
            removeCall += 1;
            return removeCall === 1
              ? json(route, { ok: false, error: "retrait refusé" }, 400)
              : json(route, { ok: true, allowedRoots: [] });
          }
          addCall += 1;
          return addCall === 1
            ? json(route, { ok: false, error: "ajout refusé" }, 400)
            : json(route, { ok: true, allowedRoots: ["/tmp/boby-root-a", "/tmp/boby-root-b"] });
        });
      },
    });
    try {
      await openSettings(page);
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      const field = page.getByLabel("Chemin d'un dossier à autoriser pour l'exécutant");
      await field.fill("/tmp/boby-root-b");
      await page.getByRole("button", { name: "Ajouter ce dossier" }).click();
      await page.getByText(/ajout refusé/).waitFor({ timeout: 20_000 });
      await field.fill("/tmp/boby-root-b");
      await page.getByRole("button", { name: "Ajouter ce dossier" }).click();
      await page.getByText("Dossier autorisé.").waitFor({ timeout: 20_000 });

      const removeBtn = page.getByRole("button", { name: /Retirer \/tmp\/boby-root-a des dossiers autorisés/ });
      await removeBtn.click();
      await page.getByText(/retrait refusé/).waitFor({ timeout: 20_000 });
      await removeBtn.click();
      await page.getByText("Dossier retiré.").waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });
});
