import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8817 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const tool = (service, index, overrides = {}) => ({
  id: `${service}.tool_${index}`,
  server_id: service,
  name: `${service}.tool_${index}`,
  description: `Outil ${index} de ${service}`,
  status: "pending",
  install_status: "pending",
  credential_only: false,
  verified: false,
  ...overrides,
});

const mcp = (id, overrides = {}) => ({
  id,
  name: id === "ready-mcp" ? "MCP prêt" : "MCP à réparer",
  transport: "http",
  endpoint: `https://${id}.example.test/mcp`,
  install_status: id === "ready-mcp" ? "ready" : "failed",
  tools_count: 2,
  last_error: id === "ready-mcp" ? null : "sonde interrompue",
  adapter_error: id === "ready-mcp" ? null : "adapter indisponible",
  tools: [
    { name: `${id}.read`, description: "Lecture" },
    { name: `${id}.write`, description: "Écriture" },
  ],
  ...overrides,
});

async function openConnectors(page) {
  await goTo(page, "Connecteurs");
  await page.getByRole("heading", { name: "Services branchés" }).waitFor();
}

describe("gate 99 — dialogues et état global", () => {
  it("rend le budget accessible, annulable au clavier et persistable", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Budget", exact: true }).click();
      const budget = page.getByRole("button", { name: "Modifier le budget quotidien" });
      await budget.click();
      const dialog = page.getByRole("dialog", { name: "Budget quotidien" });
      await dialog.waitFor();
      assert.equal(
        await dialog.getByRole("button", { name: "Annuler" }).evaluate((element) => element === document.activeElement),
        true,
      );
      await page.keyboard.press("Escape");
      assert.equal(await dialog.count(), 0);

      await budget.click();
      const input = dialog.getByRole("spinbutton", { name: /Limite/ });
      await input.fill("0");
      assert.equal(await dialog.getByRole("button", { name: "Enregistrer" }).isDisabled(), true);
      await input.fill("9.75");
      await dialog.getByRole("button", { name: "Enregistrer" }).click();
      // Le plafond est un réglage du serveur : relu par la route d'usage, plus écrit dans le navigateur.
      await page.waitForFunction(() => fetch("/api/usage/costs").then((r) => r.json()).then((j) => j.dailyBudgetUsd === 9.75));
      assert.equal(await page.evaluate(() => localStorage.getItem("boby.dailyBudget")), null);
    } finally {
      await ctx.close();
    }
  });

  it("retire un dossier autorisé via le vrai contrat Settings", async () => {
    const requests = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/settings", async (route) => {
          if (route.request().method() === "GET") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                allowedRoots: ["/tmp/projet-boby"], autoVerify: true,
                workOrderDraft: null, contextBudget: {},
              }),
            });
          }
          return route.continue();
        });
        await p.route("**/api/settings/allowed-root", async (route) => {
          if (route.request().method() === "DELETE") {
            requests.push(route.request().postDataJSON());
            return route.fulfill({
              status: 200, contentType: "application/json",
              body: JSON.stringify({ ok: true, allowedRoots: [] }),
            });
          }
          return route.continue();
        });
      },
    });
    try {
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      await page.getByRole("button", { name: "Retirer /tmp/projet-boby des dossiers autorisés" }).click();
      await page.waitForTimeout(200);
      assert.deepEqual(requests, [{ path: "/tmp/projet-boby" }]);
      assert.equal(await page.getByText("/tmp/projet-boby", { exact: true }).count(), 0);
    } finally {
      await ctx.close();
    }
  });
});

describe("gate 99 — administration Connecteurs", () => {
  it("exerce ajout, test, refresh, reconnexion, suppression et credentials", async () => {
    let addAttempts = 0;
    const deleted = [];
    const credentials = [];
    const revokedCredentials = [];
    const servers = [mcp("ready-mcp"), mcp("failed-mcp")];
    const tools = [
      ...Array.from({ length: 7 }, (_, index) => tool("slack", index)),
      tool("telegram", 0, { status: "ready", install_status: "ready", verified: true }),
    ];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/external/probe", (route) => route.fulfill({ json: { ok: true, mode: "public" } }));
        await p.route("**/api/mcp/external/servers", async (route) => {
          if (route.request().method() === "GET") {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, servers }) });
          }
          if (route.request().method() === "POST") {
            addAttempts += 1;
            return route.fulfill({
              status: 200, contentType: "application/json",
              body: JSON.stringify(addAttempts === 1
                ? { ok: false, error: "refus de politique" }
                : { ok: true, server: mcp("new-mcp", { name: "Nouveau MCP" }) }),
            });
          }
          return route.continue();
        });
        await p.route("**/api/mcp/external/servers/**", async (route) => {
          const url = route.request().url();
          if (route.request().method() === "DELETE") {
            deleted.push(url);
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
          }
          if (url.endsWith("/test")) {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, tools_count: 2, elapsed_ms: 150 }) });
          }
          if (url.endsWith("/refresh-tools")) {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, discovery: { tools_count: 2 } }) });
          }
          return route.continue();
        });
        await p.route("**/api/tools/registry", (route) => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, tools }),
        }));
        await p.route("**/api/tools/credentials", async (route) => {
          if (route.request().method() === "DELETE") {
            revokedCredentials.push(route.request().postDataJSON());
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ ok: true, deleted: 1 }),
            });
          }
          credentials.push(route.request().postDataJSON());
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
        });
        await p.route("**/api/tools/test/**", (route) => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, verified: true, detail: "Sonde live valide" }),
        }));
      },
    });
    try {
      await openConnectors(page);

      const readyCard = page.locator(".connectors-admin .bg-panel.rounded-xl").filter({ hasText: "MCP prêt" });
      await readyCard.locator("button").first().click();
      assert.match(await readyCard.innerText(), /Outils découverts/i);
      await readyCard.getByRole("button", { name: "Test" }).click();
      await page.getByText(/Test réussi : 2 outil/).waitFor();
      await page.getByText(/Test réussi : 2 outil/).click();
      await readyCard.getByRole("button", { name: "Actualiser" }).click();
      await page.waitForTimeout(200);

      const failedCard = page.locator(".connectors-admin .bg-panel.rounded-xl").filter({ hasText: "MCP à réparer" });
      assert.match(await failedCard.innerText(), /Dernière erreur.*sonde interrompue/s);
      assert.match(await failedCard.innerText(), /Adapter.*indisponible/s);
      await failedCard.getByRole("button", { name: "Reconnecter" }).click();
      await page.getByText(/reconnecté : 2 outil/).waitFor();

      await failedCard.locator("button.btn--ghost").click();
      const deleteDialog = page.getByRole("dialog", { name: /Supprimer ce service/ });
      await deleteDialog.waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await deleteDialog.count(), 0);
      await failedCard.locator("button.btn--ghost").click();
      await deleteDialog.getByRole("button", { name: "Supprimer" }).click();
      await page.waitForTimeout(200);
      assert.equal(deleted.length, 1);

      await page.getByRole("button", { name: /^Ajouter un (premier )?service$/ }).click();
      const addDialog = page.getByRole("dialog", { name: "Ajouter un service" });
      await addDialog.getByPlaceholder("Facultatif : le nom du site par défaut").fill("Nouveau MCP");
      await addDialog.getByPlaceholder("https://mcp.example.com/mcp").fill("http://localhost:3000/mcp");
      await addDialog.getByRole("button", { name: "Ajouter" }).click();
      await addDialog.getByRole("alert").waitFor();
      await addDialog.getByPlaceholder("https://mcp.example.com/mcp").fill("https://new.example.test/mcp");
      await addDialog.getByPlaceholder("Laissez vide si l'adresse suffit").fill("jeton-de-laboratoire");
      await addDialog.getByRole("button", { name: "Ajouter" }).click();
      await addDialog.getByText(/refus de politique/).waitFor();
      await addDialog.getByRole("button", { name: "Ajouter" }).click();
      await page.waitForTimeout(200);
      assert.equal(addAttempts, 2);
      assert.equal(await addDialog.count(), 0);

      const slackCard = page.locator(".connectors-admin .bg-panel.rounded-xl").filter({ has: page.getByTitle("Slack", { exact: true }) });
      assert.match(await slackCard.innerText(), /\+2 autres outils/);
      await slackCard.getByRole("button", { name: "Configurer" }).click();
      const credentialDialog = page.getByRole("dialog", { name: /Configurer slack/i });
      await credentialDialog.locator('[data-field="bot_token"]').fill("xoxb-laboratoire");
      await credentialDialog.getByRole("button", { name: "Enregistrer" }).click();
      await page.waitForTimeout(200);
      assert.deepEqual(credentials, [{ service_name: "slack", field_name: "bot_token", value: "xoxb-laboratoire" }]);
      await slackCard.getByRole("button", { name: "Tester" }).click();
      await page.getByText("Sonde live valide", { exact: true }).waitFor();
      await slackCard.getByRole("button", { name: "Révoquer Slack" }).click();
      const revokeDialog = page.getByRole("dialog", { name: /Révoquer ces identifiants/ });
      await revokeDialog.getByRole("button", { name: "Révoquer" }).click();
      await page.getByText(/Identifiants supprimés.*plus connecté/).waitFor();
      assert.deepEqual(revokedCredentials, [{ service_name: "slack" }]);
    } finally {
      await ctx.close();
    }
  });

  it("exerce zéro outil, refus HTTP et erreurs réseau sans faux succès", async () => {
    let testAttempt = 0;
    let toolTestAttempt = 0;
    const servers = [mcp("failed-mcp", { install_status: "pending", tools_count: 0, tools: [] })];
    const tools = [tool("pennylane", 0), tool("telegram", 0)];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/external/probe", (route) => route.fulfill({ json: { ok: true, mode: "public" } }));
        await p.route("**/api/mcp/external/servers", async (route) => {
          if (route.request().method() === "GET") {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, servers }) });
          }
          return route.abort("failed");
        });
        await p.route("**/api/mcp/external/servers/**", async (route) => {
          const url = route.request().url();
          if (route.request().method() === "DELETE") {
            return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: "delete refusé" }) });
          }
          if (url.endsWith("/test")) {
            testAttempt += 1;
            return route.fulfill({
              status: 200, contentType: "application/json",
              body: JSON.stringify(testAttempt === 1 ? { ok: true, tools_count: 0 } : { ok: false, error: "probe refusée" }),
            });
          }
          if (url.endsWith("/refresh-tools")) {
            return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ ok: false, error: "refresh refusé" }) });
          }
          return route.continue();
        });
        await p.route("**/api/tools/registry", (route) => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, tools }),
        }));
        await p.route("**/api/tools/credentials", (route) => route.abort("failed"));
        await p.route("**/api/tools/test/**", (route) => {
          toolTestAttempt += 1;
          if (toolTestAttempt === 1) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, verified: false, detail: "clé seule" }) });
          if (toolTestAttempt === 2) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false, detail: "sonde KO" }) });
          return route.abort("failed");
        });
      },
    });
    try {
      await openConnectors(page);
      const card = page.locator(".connectors-admin .bg-panel.rounded-xl").filter({ hasText: "MCP à réparer" });
      await card.getByRole("button", { name: "Test" }).click();
      await page.getByText(/Aucun outil trouvé : ce serveur n.est pas utilisable/).waitFor();
      await page.getByText(/Aucun outil trouvé : ce serveur n.est pas utilisable/).click();
      await card.getByRole("button", { name: "Test" }).click();
      await page.getByText(/probe refusée/).waitFor();
      await page.getByText(/probe refusée/).click();
      await card.getByRole("button", { name: "Actualiser" }).click();
      await page.getByText(/refresh refusé/).waitFor();
      await page.getByText(/refresh refusé/).click();
      await card.getByRole("button", { name: "Reconnecter" }).click();
      await page.getByText(/probe refusée/).waitFor();

      await card.locator("button.btn--ghost").click();
      const deleteDialog = page.getByRole("dialog", { name: /Supprimer ce service/ });
      await deleteDialog.getByRole("button", { name: "Supprimer" }).click();
      await page.getByText(/Suppression.*delete refusé/s).waitFor();
      await deleteDialog.getByRole("button", { name: "Annuler" }).click();

      await page.getByRole("button", { name: /^Ajouter un (premier )?service$/ }).click();
      const addDialog = page.getByRole("dialog", { name: "Ajouter un service" });
      await addDialog.getByPlaceholder("Facultatif : le nom du site par défaut").fill("Réseau KO");
      await addDialog.getByPlaceholder("https://mcp.example.com/mcp").fill("https://down.example.test/mcp");
      await addDialog.getByRole("button", { name: "Ajouter" }).click();
      await addDialog.getByRole("alert").waitFor();
      await addDialog.getByRole("button", { name: "Annuler" }).click();

      for (const [service, expected] of [
        ["Pennylane", /Pas encore vérifié : clé seule/],
        ["Telegram", /Erreur : sonde KO/],
        ["Pennylane", /Test pennylane/],
      ]) {
        const serviceCard = page.locator(".connectors-admin .bg-panel.rounded-xl").filter({ has: page.getByTitle(service, { exact: true }) });
        await serviceCard.getByRole("button", { name: "Tester" }).click();
        const toast = page.locator('[title="Cliquer pour fermer"]').filter({ hasText: expected });
        await toast.waitFor();
        assert.equal(await toast.count(), 1);
        await toast.click();
      }
      assert.equal(toolTestAttempt, 3);

      const pennylane = page.locator(".connectors-admin .bg-panel.rounded-xl").filter({ has: page.getByTitle("Pennylane", { exact: true }) });
      await pennylane.getByRole("button", { name: "Configurer" }).click();
      const credentialDialog = page.getByRole("dialog", { name: /Configurer pennylane/i });
      await credentialDialog.locator('[data-field="api_token"]').fill("token-laboratoire");
      await credentialDialog.getByRole("button", { name: "Enregistrer" }).click();
      await page.getByText(/Enregistrement pennylane/).waitFor();
    } finally {
      await ctx.close();
    }
  });
});

describe("gate 99 — panneau MCP conversationnel", () => {
  it("récupère après GET/POST refusés puis active serveur et scopes", async () => {
    let statusCalls = 0;
    let stateCalls = 0;
    let enabled = false;
    let grantedScopes = [];
    const db = new DatabaseSync(harness.dbPath);
    const now = new Date().toISOString();
    try {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
        .run("conv-mcp", "Conversation MCP", "direct", now, now);
    } finally {
      db.close();
    }
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/gateway/status?conversationId=conv-mcp", (route) => {
          statusCalls += 1;
          if (statusCalls === 1) return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
            ok: true,
            knownServers: ["mcp:my-server"],
            servers: [{
              id: "mcp:my-server", connected: true, enabledForConv: enabled, grantedScopes,
              call_state: "callable", lastError: "ancienne panne",
              tools: [{ name: "my.read", description: "Lecture", requiredScopes: ["read", "write"] }],
            }],
          }) });
        });
        await p.route("**/api/mcp/gateway/state", async (route) => {
          stateCalls += 1;
          if (stateCalls === 1) return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ ok: false }) });
          const body = route.request().postDataJSON();
          if (typeof body.enabled === "boolean") enabled = body.enabled;
          if (Array.isArray(body.grantedScopes)) grantedScopes = body.grantedScopes;
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
        });
      },
    });
    try {
      await page.getByText("Conversation MCP", { exact: true }).first().click();
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      await page.getByRole("button", { name: "Réessayer" }).click();
      await page.getByText("My Server", { exact: true }).waitFor();
      const serverToggle = page.getByRole("switch", { name: /Activer My Server/ });
      await serverToggle.click();
      await page.getByRole("button", { name: "Réessayer" }).click();
      await page.getByRole("switch", { name: /Désactiver My Server/ }).waitFor();
      const readScope = page.getByRole("checkbox", { name: /Accorder.*read.*My Server/ });
      await readScope.click();
      await page.getByRole("checkbox", { name: /Retirer.*read.*My Server/ }).waitFor();
      assert.ok(stateCalls >= 3);
    } finally {
      await ctx.close();
    }
  });
});

describe("gate 99 — installations Marketplace", () => {
  it("ferme proprement les installations MCP READY et clé API acceptée", async () => {
    let installs = 0;
    const entries = [
      { id: "gitlab", name: "GitLab", connectable: true, description: "Dépôts", category: "dev", icon_url: "🦊", auth_type: "mcp_url", mcp_url: "https://gitlab.example.test/mcp", mcp_transport: "http", tools_preview: ["gitlab.read"], free_tier: true, status: "not_installed" },
      { id: "demo_api", name: "Demo API", connectable: true, description: "Service test", category: "dev", icon_url: "🔑", auth_type: "api_key", tools_preview: ["demo.read"], free_tier: true, status: "not_installed" },
    ];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/connectors/marketplace", (route) => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, marketplace: entries }),
        }));
        await p.route("**/api/connectors/marketplace/install/**", (route) => {
          installs += 1;
          const mcpInstall = route.request().url().endsWith("/gitlab");
          return route.fulfill({
            status: 200, contentType: "application/json",
            body: JSON.stringify(mcpInstall
              ? { ok: true, tools_installed: 1, status: "ready", message: "installed" }
              : { ok: true, message: "credential stored" }),
          });
        });
      },
    });
    try {
      await goTo(page, "Catalogue");
      await page.getByRole("heading", { name: "GitLab", level: 3 }).click();
      await page.getByRole("button", { name: "Installer le serveur MCP" }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });

      await page.getByRole("heading", { name: "Demo API", level: 3 }).click();
      await page.getByPlaceholder("sk-...").fill("clé-laboratoire");
      await page.getByRole("button", { name: "Connecter Demo API" }).click();
      await page.waitForTimeout(200);
      assert.equal(installs, 2);
      assert.equal(await page.getByRole("button", { name: "Connecter Demo API" }).count(), 0);
    } finally {
      await ctx.close();
    }
  });
});
