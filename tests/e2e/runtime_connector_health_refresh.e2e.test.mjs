import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8862 });
}, { timeout: 300_000 });

after(async () => {
  if (harness) await harness.close();
});

const json = (route, body) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

function gemini(ok) {
  return {
    id: "gemini",
    displayName: "Gemini",
    tier: 1,
    kind: "cli",
    experimental: false,
    requiresManualLogin: true,
    supportsGroupDebate: true,
    supportsStreaming: true,
    enabled: true,
    health: {
      ok,
      available: true,
      authenticated: ok ? true : null,
      inference_tested: true,
      failed: !ok,
      detail: ok ? "inférence vérifiée" : "inférence runtime échouée",
    },
  };
}

async function verifyRefreshAtTurnComplete(trigger) {
  let socket = null;
  let connectorReads = 0;
  let inferenceTests = 0;
  const { ctx, page } = await harness.newPage({
    beforeGoto: async (target) => {
      await target.route(/\/api\/connectors(?:\?|$)/, (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        connectorReads += 1;
        return json(route, {
          connectors: [gemini(connectorReads === 1)],
          tier2Enabled: false,
        });
      });
      await target.route(/\/api\/connectors\/test(?:\?|$)/, (route) => {
        inferenceTests += 1;
        return json(route, { connectors: [gemini(false)], tier2Enabled: false });
      });
      await target.routeWebSocket(/\/ws$/, (ws) => { socket = ws; });
    },
  });

  try {
    // v3 : l'IA se choisit dans le sélecteur du composer ; une IA en panne y passe sous « à connecter » (option inactive).
    await page.getByRole("button", { name: /^Nouvelle demande/ }).first().click();
    await page.getByRole("button", { name: /boby choisit|Gemini/ }).first().click();
    const chip = page.getByRole("option", { name: /Gemini/ });
    await chip.waitFor({ timeout: 20_000 });
    assert.notEqual(await chip.getAttribute("aria-disabled"), "true");
    assert.equal(connectorReads, 1);
    assert.ok(socket, "le client n'a pas ouvert de WebSocket");

    socket.send(JSON.stringify(trigger));
    await page.waitForTimeout(150);
    assert.equal(connectorReads, 1, "la panne seule ne déclenche pas de sonde concurrente");

    socket.send(JSON.stringify({ type: "turn.complete", conversationId: "conv-runtime" }));
    await page.getByRole("option", { name: /Gemini/ }).and(page.locator('[aria-disabled="true"]')).waitFor({ timeout: 10_000 });

    assert.equal(connectorReads, 2, "turn.complete doit relire la santé légère exactement une fois");
    assert.equal(inferenceTests, 0, "le rafraîchissement runtime ne doit pas relancer une inférence");
    assert.equal(await chip.getAttribute("aria-disabled"), "true");
  } finally {
    await ctx.close();
  }
}

describe("santé runtime des connecteurs", () => {
  it("rafraîchit la sélection après message.done en erreur", async () => {
    await verifyRefreshAtTurnComplete({
      type: "message.done",
      messageId: "msg-gemini",
      status: "error",
    });
  });

  it("rafraîchit la sélection après cooldown", async () => {
    await verifyRefreshAtTurnComplete({
      type: "cooldown",
      connectorId: "gemini",
      connectorName: "Gemini",
      reason: "quota",
      until: Date.now() + 60_000,
    });
  });

  it("rafraîchit aussi une erreur de suivi arrivée après turn.complete", async () => {
    let socket = null;
    let connectorReads = 0;
    let inferenceTests = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await target.route(/\/api\/connectors(?:\?|$)/, (route) => {
          if (route.request().method() !== "GET") return route.fallback();
          connectorReads += 1;
          return json(route, {
            connectors: [gemini(connectorReads === 1)],
            tier2Enabled: false,
          });
        });
        await target.route(/\/api\/connectors\/test(?:\?|$)/, (route) => {
          inferenceTests += 1;
          return json(route, { connectors: [gemini(false)], tier2Enabled: false });
        });
        await target.routeWebSocket(/\/ws$/, (ws) => { socket = ws; });
      },
    });

    try {
      await page.getByRole("button", { name: /^Nouvelle demande/ }).first().click();
      await page.getByRole("button", { name: /boby choisit|Gemini/ }).first().click();
      const chip = page.getByRole("option", { name: /Gemini/ });
      await chip.waitFor({ timeout: 20_000 });
      assert.ok(socket);
      socket.send(JSON.stringify({
        type: "message.done",
        messageId: "followup-gemini",
        status: "error",
      }));
      await page.getByRole("option", { name: /Gemini/ }).and(page.locator('[aria-disabled="true"]')).waitFor({ timeout: 10_000 });
      assert.equal(connectorReads, 2);
      assert.equal(inferenceTests, 0);
      assert.equal(await chip.getAttribute("aria-disabled"), "true");
    } finally {
      await ctx.close();
    }
  });
});
