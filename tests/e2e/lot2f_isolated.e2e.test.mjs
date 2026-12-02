// LOT 2F — mocks locaux. Aucun provider, aucune vraie clé.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8797 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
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

function statusPayload(serverId, enabledForConv) {
  return {
    ok: true,
    knownServers: [serverId],
    servers: [{
      id: serverId,
      connected: true,
      enabledForConv,
      grantedScopes: ["web:read"],
      tools: [{ name: `${serverId}.search`, description: "s", requiredScopes: ["web:read"] }],
      call_state: "callable",
    }],
  };
}

async function mockConversations(p) {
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
}

async function openSettingsOnA(page) {
  await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
  await page.locator('[data-conversation-id="conv-a"]').waitFor({ timeout: 10_000 });
}

async function switchToB(page) {
  await page.getByRole("button", { name: "Rechercher", exact: true }).click();
  await page.getByRole("dialog", { name: "Palette de commandes" }).getByRole("textbox").fill("ConvBeta");
  await page.getByRole("dialog", { name: "Palette de commandes" }).getByRole("button", { name: /ConvBeta/ }).click();
  // Choisir un résultat ouvre la discussion dans la v3. Revenir aux droits de cette discussion.
  await goTo(page, "Réglages");
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
  await page.locator('[data-conversation-id="conv-b"]').waitFor({ timeout: 10_000 });
}

describe("lot2f isolé", () => {
  it("Filesystem n'accorde rien à l'activation et restaure les scopes choisis indépendamment", async () => {
    let enabled = false;
    let grantedScopes = ["fs:read", "fs:write"];
    const statePosts = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversations(p);
        await p.route("**/api/mcp/gateway/status**", (route) => route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            knownServers: ["filesystem"],
            servers: [{
              id: "filesystem",
              connected: true,
              enabledForConv: enabled,
              grantedScopes,
              tools: [
                { name: "filesystem.read_text_file", description: "Lecture", requiredScopes: ["fs:read"] },
                { name: "filesystem.write_file", description: "Écriture", requiredScopes: ["fs:read", "fs:write"] },
              ],
              call_state: "callable",
            }],
          }),
        }));
        await p.route("**/api/mcp/gateway/state", (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const body = route.request().postDataJSON();
          statePosts.push(body);
          if (typeof body.enabled === "boolean") enabled = body.enabled;
          if (Array.isArray(body.grantedScopes)) grantedScopes = [...body.grantedScopes];
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true }),
          });
        });
      },
    });
    try {
      await openSettingsOnA(page);
      const panel = page.locator('[data-testid="mcp-panel"]');
      await panel.getByRole("switch", { name: "Activer Filesystem pour cette conversation" }).click();
      await page.locator('[data-testid="mcp-panel"][data-mutating="0"]').waitFor();
      assert.deepEqual(statePosts[0], {
        server: "filesystem",
        enabled: true,
        grantedScopes: [],
        conversationId: "conv-a",
      });

      const read = panel.getByRole("checkbox", { name: "Accorder l’autorisation fs:read à Filesystem" });
      const write = panel.getByRole("checkbox", { name: "Accorder l’autorisation fs:write à Filesystem" });
      await read.click();
      await panel.getByRole("checkbox", { name: "Retirer l’autorisation fs:read à Filesystem" }).waitFor();
      assert.deepEqual(statePosts.at(-1).grantedScopes, ["fs:read"]);

      await write.click();
      await panel.getByRole("checkbox", { name: "Retirer l’autorisation fs:write à Filesystem" }).waitFor();
      assert.deepEqual(statePosts.at(-1).grantedScopes, ["fs:read", "fs:write"]);

      await panel.getByRole("checkbox", { name: "Retirer l’autorisation fs:read à Filesystem" }).click();
      await panel.getByRole("checkbox", { name: "Accorder l’autorisation fs:read à Filesystem" }).waitFor();
      assert.deepEqual(statePosts.at(-1).grantedScopes, ["fs:write"]);

      await panel.getByRole("checkbox", { name: "Retirer l’autorisation fs:write à Filesystem" }).click();
      await panel.getByRole("checkbox", { name: "Accorder l’autorisation fs:write à Filesystem" }).waitFor();
      assert.deepEqual(statePosts.at(-1).grantedScopes, []);

      await panel.getByRole("checkbox", { name: "Accorder l’autorisation fs:read à Filesystem" }).click();
      await panel.getByRole("checkbox", { name: "Retirer l’autorisation fs:read à Filesystem" }).waitFor();
      await page.reload({ waitUntil: "networkidle" });
      await openSettingsOnA(page);
      await page.getByRole("checkbox", { name: "Retirer l’autorisation fs:read à Filesystem" }).waitFor();
      assert.equal(
        await page.getByRole("checkbox", { name: "Accorder l’autorisation fs:write à Filesystem" }).isChecked(),
        false,
      );
    } finally {
      await ctx.close();
    }
  });

  it("POST succès libère les contrôles", async () => {
    let enabled = false;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversations(p);
        await p.route("**/api/mcp/gateway/status**", (route) => {
          const url = route.request().url();
          const id = url.includes("conv-b") ? "server-from-b" : "server-from-a";
          const on = url.includes("conv-a") ? enabled : false;
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(statusPayload(id, on)),
          });
        });
        await p.route("**/api/mcp/gateway/state", (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const body = route.request().postDataJSON();
          if (body.conversationId === "conv-a") enabled = Boolean(body.enabled);
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true }),
          });
        });
      },
    });
    try {
      await openSettingsOnA(page);
      await page.getByText("server-from-a", { exact: true }).waitFor({ timeout: 10_000 });
      const box = page.locator('[data-testid="mcp-panel"] input[type=checkbox]').first();
      assert.equal(await box.isDisabled(), false);
      await box.click();
      await page.locator('[data-testid="mcp-panel"][data-mutating="0"]').waitFor({ timeout: 10_000 });
      assert.equal(await box.isDisabled(), false);
      assert.equal(await box.isChecked(), true);
    } finally {
      await ctx.close();
    }
  });

  it("POST A retardé puis switch B ignore A ; retry cible B", async () => {
    const statePosts = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockConversations(p);
        await p.route("**/api/mcp/gateway/status**", (route) => {
          const url = route.request().url();
          if (url.includes("conv-a")) {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(statusPayload("server-from-a", false)),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(statusPayload("server-from-b", false)),
          });
        });
        await p.route("**/api/mcp/gateway/state", async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          const body = route.request().postDataJSON();
          statePosts.push(body);
          if (body.conversationId === "conv-a") {
            await new Promise((r) => setTimeout(r, 1500));
            return route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ ok: false, error: "fail-a" }),
            });
          }
          return route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "fail-b" }),
          });
        });
      },
    });
    try {
      await openSettingsOnA(page);
      await page.getByText("server-from-a", { exact: true }).waitFor({ timeout: 10_000 });
      await page.locator('[data-testid="mcp-panel"] input[type=checkbox]').first().click();
      await switchToB(page);
      await page.getByText("server-from-b", { exact: true }).waitFor({ timeout: 10_000 });
      await page.waitForTimeout(1800);
      const body = await page.locator("body").innerText();
      assert.equal(body.includes("server-from-b"), true);
      assert.equal(body.includes("server-from-a"), false);
      assert.equal(body.includes("fail-a"), false);
      assert.equal(await page.locator('[data-conversation-id="conv-a"]').count(), 0);

      const boxB = page.locator('[data-testid="mcp-panel"] input[type=checkbox]').first();
      await boxB.click();
      await page.getByRole("button", { name: "Réessayer" }).waitFor({ timeout: 10_000 });
      const beforeRetry = statePosts.length;
      await page.getByRole("button", { name: "Réessayer" }).click();
      await page.waitForTimeout(400);
      const afterA = statePosts.filter((b) => b.conversationId === "conv-a");
      const afterSwitch = statePosts.slice(1);
      assert.ok(statePosts.length > beforeRetry);
      assert.equal(afterSwitch.every((b) => b.conversationId === "conv-b"), true);
      assert.equal(afterA.length, 1);
    } finally {
      await ctx.close();
    }
  });
});
