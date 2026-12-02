// LOT 2E — mocks locaux. Aucun provider, aucune vraie clé.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8796 });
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
  ];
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

function statusPayload(serverId) {
  return {
    ok: true,
    knownServers: [serverId],
    servers: [{
      id: serverId,
      connected: true,
      enabledForConv: false,
      grantedScopes: ["web:read"],
      tools: [{ name: `${serverId}.search`, description: "s", requiredScopes: ["web:read"] }],
      call_state: "callable",
    }],
  };
}

describe("lot2e isolé", () => {
  it("Configurer : Slack / Telegram sans chat_id / Pennylane — field_name exacts", async () => {
    const credPosts = [];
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
        await p.route("**/api/tools/credentials", async (route) => {
          credPosts.push(route.request().postDataJSON());
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true, credential_only: true }),
          });
        });
      },
    });
    try {
      await goTo(page, "Connecteurs");
      await page.getByText("Slack", { exact: true }).waitFor({ timeout: 10_000 });

      await serviceCard(page, "Slack").getByRole("button", { name: "Configurer" }).click();
      await page.locator("[data-field=bot_token]").fill("lab-slack-bot");
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await page.getByText("Identifiants enregistrés", { timeout: 5_000 }).waitFor();

      await serviceCard(page, "Telegram").getByRole("button", { name: "Configurer" }).click();
      await page.locator("[data-field=bot_token]").fill("lab-telegram-bot");
      assert.equal(await page.locator("[data-field=default_chat_id]").inputValue(), "");
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await page.getByText("Identifiants enregistrés", { timeout: 5_000 }).waitFor();

      await serviceCard(page, "Pennylane").getByRole("button", { name: "Configurer" }).click();
      await page.locator("[data-field=api_token]").fill("lab-pennylane-token");
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await page.getByText("Identifiants enregistrés", { timeout: 5_000 }).waitFor();

      assert.deepEqual(
        credPosts.map((b) => `${b.service_name}:${b.field_name}`),
        ["slack:bot_token", "telegram:bot_token", "pennylane:api_token"],
      );
      assert.equal(credPosts.some((b) => b.field_name === "default_chat_id"), false);
      assert.equal(credPosts.some((b) => b.field_name === "api_key"), false);
    } finally {
      await ctx.close();
    }
  });

  it("McpPanel : réponse A retardée puis switch B — body/target B, pas de fuite A", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/projects", (route) => {
          if (route.request().method() === "GET") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ projects: [] }),
            });
          }
          return route.continue();
        });
        await p.route("**/api/conversations**", (route) => {
          const url = route.request().url();
          if (route.request().method() === "GET" && /\/api\/conversations\/?(\?|$)/.test(url)) {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ conversations: [conv("conv-a", "ConvAlpha"), conv("conv-b", "ConvBeta")] }),
            });
          }
          if (url.includes("/api/conversations/conv-a")) {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ conversation: conv("conv-a", "ConvAlpha"), messages: [] }),
            });
          }
          if (url.includes("/api/conversations/conv-b")) {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ conversation: conv("conv-b", "ConvBeta"), messages: [] }),
            });
          }
          return route.continue();
        });
        await p.route("**/api/mcp/gateway/status**", async (route) => {
          const url = route.request().url();
          if (url.includes("conv-a")) {
            await new Promise((r) => setTimeout(r, 1500));
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(statusPayload("server-from-a")),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(statusPayload("server-from-b")),
          });
        });
      },
    });
    try {
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      await page.locator("[data-conversation-id]").waitFor({ timeout: 10_000 });
      const firstTarget = await page.locator("[data-conversation-id]").getAttribute("data-conversation-id");
      assert.equal(firstTarget, "conv-a");

      await page.getByRole("button", { name: "Rechercher", exact: true }).click();
      await page.getByRole("dialog", { name: "Palette de commandes" }).getByRole("textbox").fill("ConvBeta");
      await page.getByRole("dialog", { name: "Palette de commandes" }).getByRole("button", { name: /ConvBeta/ }).click();
      // Choisir un résultat ouvre la discussion dans la v3. Revenir aux droits de cette discussion.
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();

      await page.locator('[data-conversation-id="conv-b"]').waitFor({ timeout: 10_000 });
      await page.getByText("server-from-b", { exact: true }).waitFor({ timeout: 10_000 });
      await page.waitForTimeout(1800);
      const body = await page.locator("body").innerText();
      assert.equal(body.includes("server-from-b"), true);
      assert.equal(body.includes("server-from-a"), false);
      assert.equal(await page.locator('[data-conversation-id="conv-b"]').count() >= 1, true);
      assert.equal(await page.locator('[data-conversation-id="conv-a"]').count(), 0);
    } finally {
      await ctx.close();
    }
  });
});
