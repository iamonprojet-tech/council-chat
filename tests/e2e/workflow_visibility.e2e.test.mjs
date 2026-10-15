// Preuves navigateur des transitions visibles ajoutées après la campagne UI :
// archivage/restauration d'une conversation et reprise d'un outil approuvé.
// Toutes les APIs métier sont simulées dans la page ; aucune donnée réelle ni
// aucun provider ne sont sollicités.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8863 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

const CONVERSATION = {
  id: "conv-visible",
  title: "Conversation réversible",
  mode: "direct",
  context_path: null,
  project_id: null,
  archived_at: null,
  created_at: "2026-08-15T12:00:00.000Z",
  updated_at: "2026-08-15T12:00:00.000Z",
};

async function mockShell(page, state) {
  await page.route("**/api/connectors", (route) =>
    json(route, { connectors: [], tier2Enabled: false }));
  await page.route("**/api/projects?*", (route) =>
    route.request().method() === "GET"
      ? json(route, { projects: [] })
      : route.fallback());
  await page.route("**/api/conversations**", (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (request.method() === "GET" && url.pathname === "/api/conversations") {
      const scope = url.searchParams.get("scope");
      return json(route, {
        conversations: scope === "archived" ? state.archived : state.active,
      });
    }
    if (request.method() === "GET" && url.pathname === `/api/conversations/${CONVERSATION.id}`) {
      return json(route, { conversation: CONVERSATION, messages: [] });
    }
    if (request.method() === "POST" && url.pathname === `/api/conversations/${CONVERSATION.id}/archive`) {
      const body = request.postDataJSON();
      state.archiveBodies.push(body);
      if (body.archived === true) {
        state.active = [];
        state.archived = [{ ...CONVERSATION, archived_at: "2026-08-15T12:05:00.000Z" }];
      } else if (body.archived === false) {
        state.active = [CONVERSATION];
        state.archived = [];
      }
      return json(route, { ok: true });
    }
    return route.fallback();
  });
}

describe("cohérence visible des workflows", () => {
  it("archive puis restaure la même conversation dans les deux vues", async () => {
    const state = {
      active: [CONVERSATION],
      archived: [],
      archiveBodies: [],
    };
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => { await mockShell(target, state); },
    });
    try {
      const actions = page.getByRole("button", { name: "Actions sur « Conversation réversible »" });
      await actions.waitFor({ timeout: 30_000 });
      await actions.click();
      await page.getByRole("menuitem", { name: /Archiver/ }).click();

      const confirmation = page.getByRole("group", {
        name: "Confirmer l'archivage de Conversation réversible",
      });
      await confirmation.getByRole("button", { name: "Confirmer", exact: true }).click();

      const archives = page.getByRole("button", { name: "Archives (1)", exact: true });
      await archives.waitFor({ timeout: 10_000 });
      assert.equal(await actions.count(), 0, "la conversation archivée doit quitter la vue active");
      await archives.click();

      const restore = page.getByRole("button", { name: "Restaurer « Conversation réversible »" });
      await restore.waitFor({ timeout: 10_000 });
      await restore.click();

      const active = page.getByRole("button", { name: "Discussions actives (1)", exact: true });
      await active.waitFor({ timeout: 10_000 });
      await active.click();
      await page.getByRole("button", { name: "Actions sur « Conversation réversible »" })
        .waitFor({ timeout: 10_000 });

      assert.deepEqual(state.archiveBodies, [{ archived: true }, { archived: false }]);
    } finally {
      await ctx.close();
    }
  });

  it("approuve un outil, garde le même run et affiche son reçu avec les deux événements", async () => {
    const shellState = { active: [CONVERSATION], archived: [], archiveBodies: [] };
    const runId = "run-visible";
    const toolId = "danger.coverage_delete";
    const receipt = { run_id: runId, tool_id: toolId, decision: "approved", status: "done" };
    const approvalBodies = [];
    let approved = false;
    let detailLoads = 0;

    const events = [
      {
        seq: 1,
        iteration: 1,
        fn_name: "human_approval",
        tool_id: toolId,
        ok: true,
        blocked_by_safety: false,
        error: null,
        result_preview: "décision approved",
      },
      {
        seq: 2,
        iteration: 1,
        fn_name: "danger__coverage_delete",
        tool_id: toolId,
        ok: true,
        blocked_by_safety: false,
        error: null,
        result_preview: "résultat outil enregistré",
      },
    ];

    const run = () => ({
      id: runId,
      conversation_id: CONVERSATION.id,
      goal: "Exécuter un outil approuvé et conserver sa trace",
      model: "modèle simulé",
      status: approved ? "done" : "needs_confirm",
      pending_tool_id: approved ? null : toolId,
      confirm_id: approved ? null : "confirm-visible",
      action_sha256: approved ? null : "a".repeat(64),
      pending_action: approved ? null : { tool_id: toolId, args_json: '{"id":"fixture"}', server: "coverage" },
      iterations: 1,
      tool_calls: approved ? 1 : 0,
      test_mode: true,
      final_text: approved ? "Outil terminé." : null,
      error: null,
      created_at: "2026-08-15T12:00:00.000Z",
      finished_at: approved ? "2026-08-15T12:01:00.000Z" : null,
      approval_receipt: approved ? receipt : null,
    });

    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await mockShell(target, shellState);
        await target.route("**/api/agentic/runs**", (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (request.method() === "GET" && url.pathname === "/api/agentic/runs") {
            return json(route, {
              ok: true,
              runs: [run()],
              total: 1,
              default_max_iterations: 8,
            });
          }
          if (request.method() === "GET" && url.pathname === `/api/agentic/runs/${runId}`) {
            detailLoads += 1;
            return json(route, { ok: true, run: run(), events: approved ? events : [] });
          }
          if (request.method() === "POST" && url.pathname === `/api/agentic/runs/${runId}/approve`) {
            approvalBodies.push(request.postDataJSON());
            approved = true;
            return json(route, {
              ok: true,
              run_id: runId,
              decision: "approved",
              status: "done",
              final_text: "Outil terminé.",
              approval_receipt: receipt,
            });
          }
          return route.fallback();
        });
      },
    });
    try {
      await page.getByRole("button", { name: "Runs agentiques", exact: true }).first().click();
      const panel = page.locator('.cc-panel[aria-label="Runs agentiques"]');
      await panel.getByRole("button", { name: "Approuver et reprendre", exact: true })
        .waitFor({ timeout: 30_000 });
      // L'action liée à l'empreinte est montrée avant l'accord.
      assert.equal(await panel.locator(".agentic-pending-args").innerText(), `coverage · ${toolId}\n{"id":"fixture"}`);
      await panel.getByRole("button", { name: "Approuver et reprendre", exact: true }).click();

      const visibleReceipt = panel.getByLabel(`Reçu d'approbation ${runId}`);
      await visibleReceipt.waitFor({ timeout: 10_000 });
      const receiptText = await visibleReceipt.innerText();
      assert.match(receiptText, new RegExp(`run ${runId}`));
      assert.match(receiptText, new RegExp(`outil ${toolId.replace(".", "\\.")}`));
      assert.match(receiptText, /décision approved/);
      assert.match(receiptText, /statut done/);

      await panel.getByText("décision approved", { exact: true }).waitFor({ timeout: 10_000 });
      await panel.getByText("résultat outil enregistré", { exact: true }).waitFor({ timeout: 10_000 });
      assert.ok(detailLoads >= 1, "le détail du même run doit être rechargé après approbation");
      assert.deepEqual(approvalBodies, [{ decision: "approved", confirm_id: "confirm-visible", action_sha256: "a".repeat(64) }]);
    } finally {
      await ctx.close();
    }
  });

  it("affiche les refus HTTP, reçus incomplets et pannes réseau d'une approbation", async () => {
    const shellState = { active: [CONVERSATION], archived: [], archiveBodies: [] };
    const runId = "run-approval-errors";
    let attempt = 0;
    let relaunchAttempt = 0;
    let listLoads = 0;
    const run = {
      id: runId,
      conversation_id: CONVERSATION.id,
      goal: "Vérifier les erreurs visibles d'approbation",
      model: "modèle simulé",
      status: "needs_confirm",
      pending_tool_id: "danger.test",
      confirm_id: "confirm-errors",
      action_sha256: "e".repeat(64),
      pending_action: { tool_id: "danger.test", args_json: "{}", server: null },
      iterations: 1,
      tool_calls: 0,
      test_mode: true,
      final_text: null,
      error: null,
      created_at: "2026-08-15T12:00:00.000Z",
      finished_at: null,
      approval_receipt: null,
    };

    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await mockShell(target, shellState);
        await target.route("**/api/agentic/run", (route) => {
          relaunchAttempt += 1;
          if (relaunchAttempt === 1) {
            return json(route, { ok: false }, 409);
          }
          return route.abort("connectionfailed");
        });
        await target.route("**/api/agentic/runs**", (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (request.method() === "GET" && url.pathname === "/api/agentic/runs") {
            listLoads += 1;
            if (listLoads === 1) {
              return json(route, { ok: true, total: 0, default_max_iterations: 8 });
            }
            return json(route, { ok: true, runs: [run], total: 1, default_max_iterations: 8 });
          }
          if (request.method() === "GET" && url.pathname === `/api/agentic/runs/${runId}`) {
            return json(route, { ok: true, run, events: [] });
          }
          if (request.method() === "POST" && url.pathname === `/api/agentic/runs/${runId}/approve`) {
            attempt += 1;
            if (attempt === 1) return json(route, { ok: false }, 409);
            if (attempt === 2) {
              return json(route, { ok: true, run_id: runId, decision: "approved", status: "done" });
            }
            run.status = "error";
            return route.abort("connectionfailed");
          }
          return route.fallback();
        });
      },
    });
    try {
      await page.getByRole("button", { name: "Runs agentiques", exact: true }).first().click();
      const panel = page.locator('.cc-panel[aria-label="Runs agentiques"]');
      await panel.getByRole("button", { name: "Rafraîchir", exact: true }).click();
      const approve = panel.getByRole("button", { name: "Approuver et reprendre", exact: true });
      await approve.waitFor({ timeout: 30_000 });

      await approve.click();
      await panel.getByText("Décision refusée (HTTP 409)", { exact: true }).waitFor({ timeout: 10_000 });

      await approve.click();
      await panel.getByText("Réponse d'approbation incomplète : aucun reçu vérifiable.", { exact: true })
        .waitFor({ timeout: 10_000 });

      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        window.__bobyOriginalFetch = original;
        window.fetch = (input, init) => {
          if (init?.method === "POST" && String(input).endsWith("/approve")) {
            return Promise.reject("approbation opaque");
          }
          return original(input, init);
        };
      });
      await approve.click();
      await panel.getByText("approbation opaque", { exact: true }).waitFor({ timeout: 10_000 });
      await page.evaluate(() => {
        window.fetch = window.__bobyOriginalFetch;
      });

      await approve.click();
      await panel.locator(".wf-banner__err").filter({ hasText: /fetch|failed|network/i })
        .waitFor({ timeout: 10_000 });
      assert.equal(attempt, 3);

      const relaunch = panel.getByRole("button", { name: "Relancer", exact: true });
      await relaunch.waitFor({ timeout: 10_000 });
      await relaunch.click();
      await panel.getByText("Relance refusée (HTTP 409)", { exact: true }).waitFor({ timeout: 10_000 });
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        window.__bobyOriginalFetch = original;
        window.fetch = (input, init) => {
          if (init?.method === "POST" && String(input).endsWith("/api/agentic/run")) {
            return Promise.reject("relance opaque");
          }
          return original(input, init);
        };
      });
      await relaunch.click();
      await panel.getByText("relance opaque", { exact: true }).waitFor({ timeout: 10_000 });
      await page.evaluate(() => {
        window.fetch = window.__bobyOriginalFetch;
      });

      await relaunch.click();
      await panel.locator(".wf-banner__err").filter({ hasText: /fetch|failed|network/i })
        .waitFor({ timeout: 10_000 });
      assert.equal(relaunchAttempt, 2);
    } finally {
      await ctx.close();
    }
  });
});
