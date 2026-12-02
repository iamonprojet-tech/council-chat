// LOT 2D — mocks locaux. Aucun provider. Tavily/Perplexity/E2B restent PENDING
// tant qu'une vraie sonde n'existe pas (jamais READY inventé).

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8795 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

function serviceCard(page, name) {
  return page.locator("div.bg-panel").filter({ has: page.getByText(name, { exact: true }) });
}

function registryTools() {
  return [
    { id: "slack.post", server_id: "slack", name: "slack.post", description: "post", status: "pending", verified: false },
    { id: "telegram.send", server_id: "telegram", name: "telegram.send", description: "send", status: "pending", verified: false },
    { id: "pennylane.list", server_id: "pennylane", name: "pennylane.list", description: "list", status: "pending", verified: false },
    { id: "tavily.search", server_id: "tavily", name: "tavily.search", description: "search", status: "pending", verified: false },
  ];
}

describe("lot2d isolé", () => {
  it("Configurer/Tester : champs live Slack/Telegram/Pennylane, pas d'api_key générique", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/external/servers", (route) => {
          if (route.request().method() === "GET") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ ok: true, servers: [] }),
            });
          }
          return route.continue();
        });
        await p.route("**/api/tools/registry**", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, tools: registryTools() }),
          }),
        );
        await p.route("**/api/tools/credentials", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, credential_only: true }),
          }),
        );
        await p.route("**/api/tools/test/**", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: true,
              verified: false,
              detail: "clé enregistrée et déchiffrable · connexion réseau non testée — PENDING",
            }),
          }),
        );
      },
    });
    try {
      await goTo(page, "Connecteurs");
      await page.getByText("Slack", { exact: true }).waitFor({ timeout: 10_000 });

      await serviceCard(page, "Slack").getByRole("button", { name: "Configurer" }).click();
      await page.getByText("Bot token Slack", { exact: true }).waitFor({ timeout: 5_000 });
      assert.equal(await page.locator("[data-field=bot_token]").count(), 1);
      assert.equal(await page.locator("[data-field=api_key]").count(), 0);
      await page.locator("[data-field=bot_token]").fill("xoxb-lab");
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await page.getByText("Identifiants enregistrés", { timeout: 5_000 }).waitFor();

      await serviceCard(page, "Telegram").getByRole("button", { name: "Configurer" }).click();
      await page.getByText("Bot token Telegram", { exact: true }).waitFor({ timeout: 5_000 });
      await page.getByText("Chat ID par défaut", { exact: true }).waitFor();
      assert.equal(await page.locator("[data-field=bot_token]").count(), 1);
      assert.equal(await page.locator("[data-field=default_chat_id]").count(), 1);
      assert.equal(await page.locator("[data-field=api_key]").count(), 0);
      await page.getByRole("button", { name: "Annuler", exact: true }).click();

      await serviceCard(page, "Pennylane").getByRole("button", { name: "Configurer" }).click();
      await page.getByText("API token Pennylane", { exact: true }).waitFor({ timeout: 5_000 });
      assert.equal(await page.locator("[data-field=api_token]").count(), 1);
      assert.equal(await page.locator("[data-field=api_key]").count(), 0);
      await page.getByRole("button", { name: "Annuler", exact: true }).click();

      await serviceCard(page, "Slack").getByRole("button", { name: "Tester" }).click();
      await page.getByRole("status").filter({hasText:/Pas encore vérifié.*connexion réseau non testée.*PENDING/}).waitFor({ timeout: 5_000 });
    } finally {
      await ctx.close();
    }
  });

  it("Reconnect : test OK + refresh 502 → erreur, jamais toast vert", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/tools/registry**", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, tools: [] }),
          }),
        );
        await p.route("**/api/mcp/external/servers", (route) => {
          if (route.request().method() === "GET") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                ok: true,
                servers: [{
                  id: "lab-mcp",
                  name: "LabMCP",
                  transport: "http",
                  endpoint: "https://example.invalid/mcp",
                  install_status: "failed",
                  tools_count: 0,
                  last_error: "stale",
                }],
              }),
            });
          }
          return route.continue();
        });
        await p.route("**/api/mcp/external/servers/lab-mcp/test", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, tools_count: 2, elapsed_ms: 12 }),
          }),
        );
        await p.route("**/api/mcp/external/servers/lab-mcp/refresh-tools", (route) =>
          route.fulfill({
            status: 502,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "refresh boom" }),
          }),
        );
      },
    });
    try {
      await goTo(page, "Connecteurs");
      await page.getByText("LabMCP", { exact: true }).waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Reconnecter", exact: true }).click();
      await page.getByText("502 serveur amont injoignable", { timeout: 8_000 }).waitFor();
      const body = await page.locator("body").innerText();
      assert.equal(body.includes("reconnecté"), false);
      assert.equal(body.includes("refresh boom"), true);
    } finally {
      await ctx.close();
    }
  });

  it("Marketplace MCP 0 outil : PENDING, modale ouverte, message actionnable", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/connectors/marketplace", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: true,
              marketplace: [
                {
                  id: "lab-zero",
                  name: "LabZeroMCP",
                  description: "zéro outil",
                  category: "dev",
                  auth_type: "mcp_url",
                  mcp_url: "https://example.invalid/mcp",
                  mcp_transport: "http",
                  tools_preview: [],
                  free_tier: true,
                  status: "pending",
                  connectable: true,
                },
                {
                  id: "tavily",
                  name: "Tavily",
                  description: "search",
                  category: "search",
                  auth_type: "api_key",
                  tools_preview: ["tavily.search"],
                  free_tier: true,
                  status: "pending",
                  connectable: true,
                },
                {
                  id: "perplexity",
                  name: "Perplexity",
                  description: "search",
                  category: "search",
                  auth_type: "api_key",
                  tools_preview: ["perplexity.search"],
                  free_tier: true,
                  status: "pending",
                  connectable: true,
                },
                {
                  id: "e2b_sandbox",
                  name: "E2B",
                  description: "sandbox",
                  category: "dev",
                  auth_type: "api_key",
                  tools_preview: ["e2b.run"],
                  free_tier: true,
                  status: "pending",
                  connectable: true,
                },
              ],
            }),
          }),
        );
        await p.route("**/api/connectors/marketplace/install/**", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: false,
              tools_installed: 0,
              status: "pending",
              connectable: true,
              message: "0 outil découvert — le connecteur reste PENDING. Vérifie l'endpoint MCP ou réessaie.",
            }),
          }),
        );
      },
    });
    try {
      await goTo(page, "Catalogue");
      await page.getByText("LabZeroMCP", { exact: true }).waitFor({ timeout: 10_000 });
      const catalog = await page.locator("body").innerText();
      assert.equal(catalog.includes("EN ATTENTE"), true);
      assert.equal(catalog.includes("CONFIGURÉ"), false);
      assert.equal(catalog.includes("Tavily"), true);
      assert.equal(catalog.includes("Perplexity"), true);
      assert.equal(catalog.includes("E2B"), true);
      await page.getByText("LabZeroMCP", { exact: true }).click();
      await page.getByRole("button", { name: "Installer le serveur MCP", exact: true }).click();
      await page.getByText("0 outil découvert — le connecteur reste PENDING", { timeout: 8_000 }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Installer le serveur MCP", exact: true }).count(), 1);
    } finally {
      await ctx.close();
    }
  });

  it("McpPanel : mutation 403 réelle + scope 403, contrôles disabled pendant mutating", async () => {
    let stateCalls = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/gateway/status**", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: true,
              knownServers: ["tavily"],
              servers: [{
                id: "tavily",
                connected: true,
                enabledForConv: true,
                grantedScopes: [],
                tools: [{ name: "tavily.search", description: "s", requiredScopes: ["web:read"] }],
                call_state: "callable",
              }],
            }),
          }),
        );
        await p.route("**/api/mcp/gateway/state", async (route) => {
          stateCalls += 1;
          const body = route.request().postDataJSON();
          await new Promise((r) => setTimeout(r, 400));
          if (body && Array.isArray(body.grantedScopes)) {
            return route.fulfill({
              status: 403,
              contentType: "application/json",
              body: JSON.stringify({ ok: false, error: "scope denied" }),
            });
          }
          return route.fulfill({
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "activation denied" }),
          });
        });
      },
    });
    try {
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      const serverBox = page.getByRole("switch", { name: /Tavily pour cette conversation/i });
      await serverBox.waitFor({ timeout: 10_000 });
      await serverBox.click();
      await page.waitForTimeout(50);
      const disabledDuring = await page.getByRole("switch", { name: /Tavily pour cette conversation/i }).isDisabled();
      assert.equal(disabledDuring, true);
      await page.getByRole("alert").waitFor({ timeout: 10_000 });
      assert.equal((await page.getByRole("alert").innerText()).includes("HTTP 403"), true);
      await page.getByRole("checkbox", { name: /Accorder l’autorisation web:read à Tavily/i }).click();
      await page.getByRole("alert").waitFor({ timeout: 10_000 });
      const alert = await page.getByRole("alert").innerText();
      assert.equal(alert.includes("HTTP 403"), true);
      assert.ok(stateCalls >= 2);
    } finally {
      await ctx.close();
    }
  });

  it("?v3=monolith : preview inert, aucun contrôle interactif", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?v3=monolith",
      readySelector: '[data-testid="v3-monolith-preview"]',
    });
    try {
      const preview = page.getByTestId("v3-monolith-preview");
      await preview.waitFor({ timeout: 10_000 });
      const inert = await preview.evaluate((el) => el.hasAttribute("inert") || el.inert === true);
      assert.equal(inert, true);
      assert.equal(await page.getByRole("button", { name: "Catalogue", exact: true }).count(), 0);
      assert.equal(await page.locator("input, button, select, textarea").count(), 0);
      const text = await preview.innerText();
      assert.equal(text.includes("Preview non interactive"), true);
    } finally {
      await ctx.close();
    }
  });
});
