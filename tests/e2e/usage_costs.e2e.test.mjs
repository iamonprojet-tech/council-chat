// Preuve UI locale des coûts 7j. L'agrégat HTTP est intercepté : aucun
// fournisseur, canal externe ou secret n'est sollicité.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8893, v3: false });
  // Ce panneau et sa métrique de session appartiennent au shell classique.
  const { ctx, page } = await harness.newPage();
  try {
    const changed = await page.evaluate(async () => (await fetch("/api/settings/features", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ui.v2.enabled", value: false }),
    })).json());
    assert.equal(changed.ok, true);
  } finally { await ctx.close(); }
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

const usageFixture = {
  basis: "persisted_messages_estimate_v1",
  timezone: "UTC",
  days: [
    { date: "2026-08-27", estimatedUsd: 0 },
    { date: "2026-08-28", estimatedUsd: 0 },
    { date: "2026-08-29", estimatedUsd: 0 },
    { date: "2026-08-30", estimatedUsd: 0 },
    { date: "2026-08-31", estimatedUsd: 0 },
    { date: "2026-09-01", estimatedUsd: 0 },
    { date: "2026-09-02", estimatedUsd: 0.004 },
  ],
  totalEstimatedUsd: 0.004,
};

const microCostConversation = {
  id: "conv-micro-cost",
  title: "Session micro-coût",
  mode: "direct",
  context_path: null,
  project_id: null,
  created_at: "2026-09-02T12:00:00.000Z",
  updated_at: "2026-09-02T12:00:00.000Z",
};

const microCostMessage = {
  id: "msg-micro-cost",
  conversation_id: microCostConversation.id,
  role: "assistant",
  author_id: "codex",
  author_name: "Codex",
  tier: 1,
  round: 0,
  content: "x".repeat(160),
  status: "done",
  meta: {},
  thinking: null,
  created_at: "2026-09-02T12:00:00.000Z",
};

async function mockMicroCostSession(page) {
  await page.route("**/api/usage/costs", (route) => json(route, usageFixture));
  await page.route("**/api/projects", (route) =>
    route.request().method() === "GET" ? json(route, { projects: [] }) : route.continue());
  await page.route("**/api/conversations**", (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const url = route.request().url();
    if (url.includes(`/api/conversations/${microCostConversation.id}`)) {
      return json(route, {
        conversation: microCostConversation,
        messages: [microCostMessage],
      });
    }
    return json(route, { conversations: [microCostConversation] });
  });
}

async function openUsagePanel(page) {
  await page.getByRole("button", { name: "Afficher le panneau système" }).click();
  const section = page.locator(".bclaude__sys-sec").filter({ hasText: "Usage estimé 7j" });
  await section.waitFor({ timeout: 20_000 });
  return section;
}

describe("coûts 7j — contrat d'affichage", () => {
  it("affiche une session positive de 0,0004 USD sans faux zéro dans les deux shells", async () => {
    for (const shell of [
      { path: "/", selector: ".bclaude__stat", shown: "moins de 0,01 $ estimé" },
      { path: "/?ui=legacy", selector: ".cc-topbar__metric", shown: "$0.0004" },
    ]) {
      const { ctx, page } = await harness.newPage({
        path: shell.path,
        readySelector: shell.path.includes("legacy") ? ".cc-topbar" : ".bclaude__top",
        beforeGoto: mockMicroCostSession,
      });
      try {
        const metric = page.locator(shell.selector).filter({ hasText: /session/i });
        await metric.getByText(shell.shown, { exact: true }).waitFor({ timeout: 20_000 });
        assert.equal(await metric.getByText("$0.000", { exact: true }).count(), 0);
      } finally {
        await ctx.close();
      }
    }
  });

  it("charge l'interface sans attendre qu'Usage réponde", async () => {
    const usage = Promise.withResolvers();
    const projects = Promise.withResolvers();
    const release = Promise.withResolvers();
    let loadingPage;
    const opening = harness.newPage({
      beforeGoto: async (p) => {
        loadingPage = p;
        await p.route("**/api/usage/costs", async (route) => {
          usage.resolve();
          await release.promise;
          return json(route, usageFixture);
        });
        await p.route("**/api/projects", (route) => {
          if (route.request().method() !== "GET") return route.continue();
          projects.resolve();
          return json(route, { projects: [] });
        });
      },
    });
    opening.catch(error => { usage.reject(error); projects.reject(error); });
    let timer;
    try {
      await Promise.race([
        Promise.all([usage.promise, projects.promise]),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Le chargement des projets attend le coût")), 15_000); }),
      ]);
      await loadingPage.locator(".bclaude__top").waitFor({ timeout: 5_000 });
    } finally {
      clearTimeout(timer);
      release.resolve();
      const { ctx } = await opening;
      await ctx.close();
    }
  });

  it("affiche 0,004 USD avec une précision qui ne le transforme pas en zéro", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/usage/costs", (route) => json(route, usageFixture));
      },
    });
    try {
      const usage = await openUsagePanel(page);
      const aggregate = await page.evaluate(async () => (await (await fetch("/api/usage/costs")).json()).totalEstimatedUsd);
      assert.equal(aggregate, 0.004);
      await usage.getByText("moins de 0,01 $ estimé", { exact: true }).waitFor({ timeout: 20_000 });
      assert.equal(await usage.getByText(/^0,00\s*\$/).count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("affiche Indisponible, jamais zéro, si l'agrégat HTTP est invalide", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/usage/costs", (route) =>
          json(route, { error: "fixture usage invalide" }, 502));
      },
    });
    try {
      const usage = await openUsagePanel(page);
      await usage.getByText("Indisponible", { exact: true }).waitFor({ timeout: 20_000 });
      assert.equal(await usage.getByText(/^0,00\s*\$/).count(), 0);
    } finally {
      await ctx.close();
    }
  });
});
