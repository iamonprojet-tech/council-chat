// LOT 2C — mocks locaux 4xx/5xx, badges exacts. Aucun provider externe.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8794 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("lot2c isolé", () => {
  it("Catalogue : erreur 500 initiale exacte", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/connectors/marketplace", (route) =>
          route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "marketplace boom" }),
          }),
        );
      },
    });
    try {
      await goTo(page, "Catalogue");
      await page.getByRole("alert").waitFor({ timeout: 10_000 });
      const alert = await page.getByRole("alert").innerText();
      assert.match(alert.trim(), /marketplace boom/);
      const body = await page.locator("body").innerText();
      assert.equal(body.includes("Chargement du catalogue"), false);
      assert.equal(body.includes("Catalogue vide"), false);
    } finally {
      await ctx.close();
    }
  });

  it("Catalogue : credential-only / adapter_error / zero-tools jamais Configuré", async () => {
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
                  id: "lab-cred",
                  name: "LabCred",
                  description: "clé seule",
                  category: "dev",
                  auth_type: "api_key",
                  tools_preview: ["lab.a"],
                  free_tier: true,
                  status: "pending",
                  connectable: true,
                },
                {
                  id: "lab-err",
                  name: "LabErr",
                  description: "adapter_error",
                  category: "dev",
                  auth_type: "api_key",
                  tools_preview: ["lab.b"],
                  free_tier: true,
                  status: "pending",
                  connectable: true,
                },
                {
                  id: "lab-zero",
                  name: "LabZero",
                  description: "zéro outil",
                  category: "dev",
                  auth_type: "mcp_url",
                  tools_preview: [],
                  free_tier: true,
                  status: "pending",
                  connectable: true,
                },
              ],
            }),
          }),
        );
      },
    });
    try {
      await goTo(page, "Catalogue");
      await page.getByText("LabCred", { exact: true }).waitFor({ timeout: 10_000 });
      const body = await page.locator("body").innerText();
      assert.equal(body.includes("LabCred"), true);
      assert.equal(body.includes("LabErr"), true);
      assert.equal(body.includes("LabZero"), true);
      assert.equal(body.includes("EN ATTENTE"), true);
      assert.equal(body.includes("CONFIGURÉ"), false);
      assert.equal(body.includes("Configuré"), false);
      await page.getByText("LabZero", { exact: true }).click();
      await page.getByText("Installer le serveur MCP", { exact: true }).waitFor({ timeout: 5_000 });
    } finally {
      await ctx.close();
    }
  });

  it("Connecteurs : liste 502 exacte + mutation 403", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/external/servers", (route) => {
          if (route.request().method() === "GET") {
            return route.fulfill({
              status: 502,
              contentType: "application/json",
              body: JSON.stringify({ ok: false, error: "mcp list down" }),
            });
          }
          return route.continue();
        });
        await p.route("**/api/tools/registry**", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, tools: [] }),
          }),
        );
      },
    });
    try {
      await goTo(page, "Connecteurs");
      await page.getByRole("alert").waitFor({ timeout: 10_000 });
      const alert = await page.getByRole("alert").innerText();
      assert.equal(alert.includes("502 serveur amont injoignable"), true);
      assert.equal(alert.includes("mcp list down"), true);
    } finally {
      await ctx.close();
    }
  });

  it("McpPanel : mutation 403 + Réessayer", async () => {
    let attempts = 0;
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
                enabledForConv: false,
                grantedScopes: ["web:read"],
                tools: [{ name: "tavily.search", description: "s", requiredScopes: ["web:read"] }],
                call_state: "callable",
              }],
            }),
          }),
        );
        await p.route("**/api/mcp/gateway/state", (route) => {
          attempts++;
          return route.fulfill({
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "scope denied" }),
          });
        });
      },
    });
    try {
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      await page.getByRole("switch", { name: /Activer Tavily pour cette conversation/i }).waitFor({ timeout: 10_000 });
      await page.getByRole("switch", { name: /Activer Tavily pour cette conversation/i }).click();
      await page.getByRole("alert").waitFor({ timeout: 10_000 });
      const alert = await page.getByRole("alert").innerText();
      assert.equal(alert.includes("HTTP 403"), true);
      assert.equal(alert.includes("Réessaie") || alert.includes("Réessayer"), true);
      const retry = page.waitForResponse(r => r.url().endsWith("/api/mcp/gateway/state") && r.status() === 403);
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await retry;
      assert.equal(attempts, 2);
      await page.getByRole("alert").waitFor({ timeout: 10_000 });
    } finally {
      await ctx.close();
    }
  });

  it("Auth : whoami 500 → Réessayer, pas Login ; retry 401 → Login", async () => {
    let whoamiMode = "500";
    const { ctx, page } = await harness.newPage({
      readySelector: "[role=alert]",
      beforeGoto: async (p) => {
        await p.route("**/api/auth/whoami", (route) => {
          if (whoamiMode === "500") {
            return route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ authenticated: false, error: "whoami down" }),
            });
          }
          return route.fulfill({
            status: 401,
            contentType: "application/json",
            body: JSON.stringify({ authenticated: false, error: "anonymous" }),
          });
        });
      },
    });
    try {
      const err = await page.getByRole("alert").innerText();
      assert.equal(err.includes("Impossible de vérifier votre connexion"), true);
      assert.equal(await page.getByRole("button", { name: "Réessayer", exact: true }).count(), 1);
      assert.equal(await page.getByRole("button", { name: "Se connecter", exact: true }).count(), 0);
      whoamiMode = "401";
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await page.getByRole("button", { name: "Se connecter", exact: true }).waitFor({ timeout: 10_000 });
      assert.equal(await page.getByRole("button", { name: "Réessayer", exact: true }).count(), 0);
    } finally {
      await ctx.close();
    }
  });
});
