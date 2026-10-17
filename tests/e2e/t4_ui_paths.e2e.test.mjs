// T4 — chemins d'abandon du panneau MCP conversationnel.
//
// PÉRIMÈTRE DE VÉRITÉ / CE QUI EST SUBSTITUÉ À LA FRONTIÈRE HTTP
// ---------------------------------------------------------------
// Le harnais démarre un VRAI backend boby (`buildApp`, SQLite jetable) : les
// conversations utilisées ici sont réellement insérées en base et réellement
// servies par `/api/conversations`. En revanche, DEUX routes sont interceptées
// par Playwright :
//   - GET  /api/mcp/gateway/status  (contenu + LATENCE)
//   - POST /api/mcp/gateway/state   (code de retour + LATENCE)
// Elles ne prouvent donc RIEN du backend MCP. Elles servent uniquement à
// ORDONNER de façon déterministe une course que le réseau réel produit
// spontanément : une requête encore en vol quand l'utilisateur quitte l'écran
// ou change de conversation. Les réponses simulées restent de la forme exacte
// que la route réelle émet (`{ ok, knownServers, servers }`, `{ ok: true }`) —
// aucune forme impossible n'est fabriquée.
//
// Ce qui est réellement vérifié : l'état d'INTERFACE après l'abandon. Aucune
// assertion ici ne dit quoi que ce soit de l'état serveur.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8890 });
  const db = new DatabaseSync(harness.dbPath);
  const now = new Date().toISOString();
  try {
    const insert = db.prepare(
      "INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)",
    );
    insert.run("conv-t4-a", "Fil MCP Alpha", "direct", now, now);
    insert.run("conv-t4-b", "Fil MCP Beta", "direct", now, now);
  } finally {
    db.close();
  }
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function json(route, body, status = 200) {
  return route
    .fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
    .catch(() => {
      /* requête abandonnée par le client : c'est précisément le cas testé */
    });
}

/** Forme exacte de la réponse de /api/mcp/gateway/status. */
function statusBody(serverId, { enabled = true } = {}) {
  return {
    ok: true,
    knownServers: [serverId],
    servers: [{
      id: serverId,
      connected: true,
      enabledForConv: enabled,
      grantedScopes: [],
      tools: [{ name: `${serverId}.read`, description: "Lecture", requiredScopes: ["web:read"] }],
      call_state: "callable",
    }],
  };
}

async function installDeferredMcpFetch(page) {
  await page.addInitScript(() => {
    const realFetch = globalThis.fetch.bind(globalThis);
    const pending = new Map();
    let mode = "pass";

    const responseFor = (url) => {
      const conversation = new URL(url, location.origin).searchParams.get("conversationId");
      const serverId = conversation === "conv-t4-b" ? "mcp:t4-beta" : "mcp:t4-alpha";
      return {
        ok: true,
        knownServers: [serverId],
        servers: [{
          id: serverId,
          connected: true,
          enabledForConv: true,
          grantedScopes: [],
          tools: [{ name: `${serverId}.read`, description: "Lecture", requiredScopes: ["web:read"] }],
          call_state: "callable",
        }],
      };
    };
    const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
    const park = (key, release) => new Promise((resolve) => {
      pending.set(key, () => resolve(release()));
    });

    globalThis.__mcpTestControl = {
      setMode(next) { mode = next; },
      pending() { return [...pending.keys()]; },
      release(key) {
        const resume = pending.get(key);
        if (!resume) throw new Error(`barrière MCP absente: ${key}`);
        pending.delete(key);
        resume();
      },
    };

    globalThis.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      const method = init?.method ?? (typeof input === "string" ? "GET" : input.method);
      if (url.includes("/api/mcp/gateway/status")) {
        const body = responseFor(url);
        const selected = mode;
        if (selected === "status-fail") return Promise.resolve(jsonResponse({ ok: false }, 503));
        if (selected === "status-response") {
          return park("status-response", () => jsonResponse(body));
        }
        if (selected === "status-json") {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => park("status-json", () => body),
          });
        }
        return Promise.resolve(jsonResponse(body));
      }
      if (url.includes("/api/mcp/gateway/state") && method === "POST" && mode === "state-response") {
        return park("state-response", () => jsonResponse({ ok: true }));
      }
      if (url.includes("/api/mcp/gateway/state") && method === "POST") {
        return Promise.resolve(jsonResponse({ ok: true }));
      }
      return realFetch(input, init);
    };
  });
}

async function setMcpMode(page, mode) {
  await page.evaluate((next) => globalThis.__mcpTestControl.setMode(next), mode);
}

async function waitForMcpBarrier(page, key) {
  await page.waitForFunction((name) => globalThis.__mcpTestControl.pending().includes(name), key);
}

async function releaseMcpBarrier(page, key) {
  await page.evaluate((name) => globalThis.__mcpTestControl.release(name), key);
}

async function openConversation(page, title) {
  await page.getByText(title, { exact: true }).first().click();
}

/**
 * Bascule de conversation SANS quitter l'écran courant : la liste latérale
 * n'est affichée que sur l'onglet Discussions, mais la palette de commandes
 * (⌘/Ctrl+K) reste accessible depuis n'importe quel écran. C'est le chemin
 * qu'un utilisateur emprunte réellement pour changer de fil depuis Réglages.
 */
async function switchConversationFromPalette(page, title) {
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Palette de commandes" });
  await palette.waitFor({ timeout: 20_000 });
  await palette.locator("input.cc-palette-input").fill(title);
  await palette.locator(".cc-palette-item").filter({ hasText: title }).first().click();
  await palette.waitFor({ state: "detached", timeout: 20_000 });
}

async function openSettings(page) {
  await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
  await page.getByRole("heading", { name: "Réglages" }).waitFor({ timeout: 20_000 });
  await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
}

describe("T4 — panneau MCP : requêtes abandonnées", () => {
  it("ignore les réponses GET devenues obsolètes avant et pendant leur décodage", async () => {
    const { ctx, page } = await harness.newPage({ beforeGoto: installDeferredMcpFetch });
    try {
      await openConversation(page, "Fil MCP Alpha");
      await setMcpMode(page, "status-response");
      await openSettings(page);
      await waitForMcpBarrier(page, "status-response");
      await setMcpMode(page, "pass");
      await switchConversationFromPalette(page, "Fil MCP Beta");
      await page.locator('[data-testid="mcp-panel"][data-conversation-id="conv-t4-b"]')
        .waitFor({ timeout: 20_000 });
      await releaseMcpBarrier(page, "status-response");
      await page.getByText("mcp:t4-beta", { exact: true }).waitFor({ timeout: 20_000 });

      await setMcpMode(page, "status-json");
      await switchConversationFromPalette(page, "Fil MCP Alpha");
      await waitForMcpBarrier(page, "status-json");
      await setMcpMode(page, "pass");
      await switchConversationFromPalette(page, "Fil MCP Beta");
      await page.locator('[data-testid="mcp-panel"][data-conversation-id="conv-t4-b"]')
        .waitFor({ timeout: 20_000 });
      await releaseMcpBarrier(page, "status-json");
      assert.equal(await page.locator('[data-testid="mcp-panel"]').getAttribute("data-conversation-id"), "conv-t4-b");
      assert.equal(await page.locator(".mcp-panel--error").count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("ignore les rejeux GET et la mutation POST devenus obsolètes", async () => {
    const { ctx, page } = await harness.newPage({ beforeGoto: installDeferredMcpFetch });
    try {
      await openConversation(page, "Fil MCP Alpha");
      await setMcpMode(page, "status-fail");
      await openSettings(page);
      await page.locator(".mcp-panel--error").waitFor({ timeout: 20_000 });

      await setMcpMode(page, "status-response");
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await waitForMcpBarrier(page, "status-response");
      await setMcpMode(page, "pass");
      await switchConversationFromPalette(page, "Fil MCP Beta");
      await page.locator('[data-testid="mcp-panel"][data-conversation-id="conv-t4-b"]')
        .waitFor({ timeout: 20_000 });
      await releaseMcpBarrier(page, "status-response");

      await setMcpMode(page, "status-fail");
      await switchConversationFromPalette(page, "Fil MCP Alpha");
      await page.locator(".mcp-panel--error").waitFor({ timeout: 20_000 });
      await setMcpMode(page, "status-json");
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await waitForMcpBarrier(page, "status-json");
      await setMcpMode(page, "pass");
      await switchConversationFromPalette(page, "Fil MCP Beta");
      await page.locator('[data-testid="mcp-panel"][data-conversation-id="conv-t4-b"]')
        .waitFor({ timeout: 20_000 });
      await releaseMcpBarrier(page, "status-json");

      await switchConversationFromPalette(page, "Fil MCP Alpha");
      const alpha = page.locator('[data-testid="mcp-panel"][data-conversation-id="conv-t4-a"]');
      await alpha.waitFor({ timeout: 20_000 });
      await setMcpMode(page, "state-response");
      await alpha.getByRole("checkbox", { name: /autorisation web:read/ }).click();
      await waitForMcpBarrier(page, "state-response");
      await setMcpMode(page, "pass");
      await switchConversationFromPalette(page, "Fil MCP Beta");
      await page.locator('[data-testid="mcp-panel"][data-conversation-id="conv-t4-b"]')
        .waitFor({ timeout: 20_000 });
      await releaseMcpBarrier(page, "state-response");
      assert.equal(await page.locator('[data-testid="mcp-panel"]').getAttribute("data-mutating"), "0");
      assert.equal(await page.locator(".mcp-panel--error").count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("quitter les Réglages pendant un « Réessayer » n'affiche pas l'annulation comme une panne", async () => {
    let statusCalls = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/gateway/status**", async (route) => {
          statusCalls += 1;
          // 1) panne réseau : le panneau propose « Réessayer ».
          if (statusCalls === 1) return route.abort("failed");
          // 2) réponse LENTE : le rechargement est encore en vol quand
          //    l'utilisateur quitte l'écran (le cleanup du composant abandonne
          //    alors la requête sans changer de conversation).
          if (statusCalls === 2) {
            await sleep(6_000);
            return json(route, statusBody("mcp:t4-alpha"));
          }
          return json(route, statusBody("mcp:t4-alpha"));
        });
      },
    });
    try {
      await openConversation(page, "Fil MCP Alpha");
      await openSettings(page);
      await page.locator(".mcp-panel--error").waitFor({ timeout: 20_000 });

      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      // Le rechargement est parti : l'erreur a disparu, le panneau charge.
      await page.locator(".mcp-panel--error").waitFor({ state: "detached", timeout: 20_000 });

      // L'utilisateur n'attend pas et quitte les Réglages : le panneau est
      // démonté, sa requête est abandonnée.
      await page.getByRole("button", { name: "Discussions", exact: true }).first().click();
      await page.getByRole("heading", { name: "Réglages" }).waitFor({ state: "detached", timeout: 20_000 });
      await sleep(500);

      // Retour aux Réglages : le panneau repart d'une requête neuve et affiche
      // l'état réel. L'abandon précédent n'a laissé aucune erreur derrière lui.
      await openSettings(page);
      await page.locator('[data-testid="mcp-panel"]').waitFor({ timeout: 20_000 });
      await page.getByText("1 outil disponible").waitFor({ timeout: 20_000 });
      assert.equal(await page.locator(".mcp-panel--error").count(), 0);
      assert.ok(statusCalls >= 3, `statusCalls=${statusCalls}`);
    } finally {
      await ctx.close();
    }
  });

  it("changer de conversation pendant l'écriture d'un scope n'importe pas l'échec dans le nouveau fil", async () => {
    let statePosts = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/gateway/status**", (route) => {
          const url = route.request().url();
          return json(route, url.includes("conv-t4-b")
            ? statusBody("mcp:t4-beta")
            : statusBody("mcp:t4-alpha"));
        });
        await p.route("**/api/mcp/gateway/state", async (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          statePosts += 1;
          // POST LENT : encore en vol quand l'utilisateur change de fil.
          await sleep(6_000);
          return json(route, { ok: true });
        });
      },
    });
    try {
      await openConversation(page, "Fil MCP Alpha");
      await openSettings(page);
      const panel = page.locator('[data-testid="mcp-panel"]');
      await panel.waitFor({ timeout: 20_000 });
      assert.equal(await panel.getAttribute("data-conversation-id"), "conv-t4-a");

      await panel.getByRole("checkbox", { name: /autorisation web:read/ }).click();
      await panel.getByText("Modification…").waitFor({ timeout: 20_000 });

      // L'utilisateur bascule sur un autre fil sans attendre la fin.
      await switchConversationFromPalette(page, "Fil MCP Beta");
      await page.locator('[data-testid="mcp-panel"][data-conversation-id="conv-t4-b"]')
        .waitFor({ timeout: 20_000 });
      await page.getByText("mcp:t4-beta", { exact: true }).waitFor({ timeout: 20_000 });

      // La mutation abandonnée du fil Alpha ne teinte pas le fil Beta :
      // ni erreur, ni indicateur de modification, ni bouton de rejeu.
      await sleep(7_000);
      const beta = page.locator('[data-testid="mcp-panel"]');
      assert.equal(await beta.getAttribute("data-conversation-id"), "conv-t4-b");
      assert.equal(await beta.getAttribute("data-mutating"), "0");
      assert.equal(await page.locator(".mcp-panel--error").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Réessayer", exact: true }).count(), 0);
      assert.equal(statePosts, 1);
    } finally {
      await ctx.close();
    }
  });

  it("changer de conversation pendant le REJEU d'une mutation ne fait pas resurgir l'échec", async () => {
    let statePosts = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/mcp/gateway/status**", (route) => {
          const url = route.request().url();
          return json(route, url.includes("conv-t4-b")
            ? statusBody("mcp:t4-beta")
            : statusBody("mcp:t4-alpha"));
        });
        await p.route("**/api/mcp/gateway/state", async (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          statePosts += 1;
          // 1er POST : refusé → le panneau propose un rejeu de la mutation.
          if (statePosts === 1) return json(route, { ok: false }, 503);
          // 2e POST (le rejeu) : LENT, encore en vol au changement de fil.
          await sleep(6_000);
          return json(route, { ok: true });
        });
      },
    });
    try {
      await openConversation(page, "Fil MCP Alpha");
      await openSettings(page);
      const panel = page.locator('[data-testid="mcp-panel"]');
      await panel.waitFor({ timeout: 20_000 });

      await panel.getByRole("checkbox", { name: /autorisation web:read/ }).click();
      const error = panel.locator(".mcp-panel--error");
      await error.waitFor({ timeout: 20_000 });
      assert.match(await error.innerText(), /modification de scope refusée/);

      // Rejeu de la MUTATION (pas un simple rechargement).
      await page.getByRole("button", { name: "Réessayer", exact: true }).click();
      await panel.getByText("Modification…").waitFor({ timeout: 20_000 });

      // Bascule de fil pendant le rejeu.
      await switchConversationFromPalette(page, "Fil MCP Beta");
      await page.locator('[data-testid="mcp-panel"][data-conversation-id="conv-t4-b"]')
        .waitFor({ timeout: 20_000 });

      await sleep(7_000);
      const beta = page.locator('[data-testid="mcp-panel"]');
      assert.equal(await beta.getAttribute("data-conversation-id"), "conv-t4-b");
      assert.equal(await beta.getAttribute("data-mutating"), "0");
      assert.equal(await page.locator(".mcp-panel--error").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Réessayer", exact: true }).count(), 0);
      assert.equal(statePosts, 2);
    } finally {
      await ctx.close();
    }
  });
});
