// LOT 8 — Atelier (Classroom), centre de commande et ordres de travail.
//
// Trois surfaces qui n'existaient qu'en chemin nominal dans la campagne :
// on exerce ici leurs états d'échec réels (capacité absente, serveur en
// erreur, réseau coupé), leurs validations de saisie et la variante
// « tiroir » (non pleine page) du panneau d'ordres de travail.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

const PORT = 8872;
let harness;

before(async () => {
  harness = await startHarness({ port: PORT });
}, { timeout: 240_000 });

after(async () => {
  if (harness) await harness.close();
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function connector(id, overrides = {}) {
  return {
    id,
    displayName: id,
    enabled: true,
    tier: 1,
    health: { ok: true, cooldownUntil: 0, lastCheck: "2026-08-15T12:00:00.000Z" },
    ...overrides,
  };
}

describe("lot8 — Atelier : états d'indisponibilité", () => {
  it("distingue « non activé » (404), « indisponible » (5xx) et réseau coupé", async () => {
    let mode = "404";
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/classroom/runs", (route) => {
          if (route.request().method() !== "GET") return route.continue();
          if (mode === "404") return json(route, { error: "absent" }, 404);
          if (mode === "500") return json(route, { error: "boom" }, 500);
          if (mode === "abort") return route.abort("failed");
          return json(route, { ok: true, runs: [] });
        });
      },
    });
    try {
      await page.getByRole("button", { name: "Atelier", exact: true }).first().click();

      // 404 : la capacité n'est pas activée côté serveur — dit tel quel, avec
      // la consigne d'administration, et « Nouvelle session » reste bloqué.
      await page.getByText("Atelier non activé", { exact: true }).waitFor({ timeout: 30_000 });
      await page.getByText("L'Atelier n'est pas activé sur ce serveur.", { exact: true }).waitFor();
      assert.equal(
        await page.getByText("Un administrateur doit activer cette capacité côté serveur avant de créer une session.", { exact: true }).count(),
        1,
      );
      assert.equal(await page.getByRole("button", { name: /Nouvelle session/ }).isDisabled(), true);

      // 5xx : ce n'est PAS « non activé », le libellé change et le code HTTP
      // réel est repris.
      mode = "500";
      await page.getByRole("button", { name: /Rafraîchir/ }).click();
      await page.getByText("Atelier indisponible", { exact: true }).waitFor({ timeout: 15_000 });
      await page.getByText("L'Atelier est momentanément indisponible (HTTP 500).", { exact: true }).waitFor();
      assert.equal(await page.getByText("Un administrateur doit activer cette capacité côté serveur avant de créer une session.", { exact: true }).count(), 0);

      // Réseau coupé : l'erreur n'a aucun code HTTP, l'UI ne l'invente pas.
      mode = "abort";
      await page.getByRole("button", { name: /Rafraîchir/ }).click();
      await page.getByText("Atelier indisponible", { exact: true }).waitFor({ timeout: 15_000 });
      assert.equal(await page.getByText("Atelier non activé", { exact: true }).count(), 0);

      // Retour à la normale : le bouton de création se débloque.
      mode = "ok";
      await page.getByRole("button", { name: /Rafraîchir/ }).click();
      await page.getByText("Aucune session pour l'instant", { exact: true }).waitFor({ timeout: 15_000 });
      assert.equal(await page.getByRole("button", { name: /Nouvelle session/ }).isDisabled(), false);
    } finally {
      await ctx.close();
    }
  });

  it("refuse une session sous les minimums avant d'appeler le serveur", async () => {
    const created = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/classroom/runs", (route) => {
          if (route.request().method() === "POST") {
            created.push(route.request().postDataJSON());
            return json(route, { ok: true, run: { id: "run-1" } });
          }
          return json(route, { ok: true, runs: [] });
        });
        await p.route("**/api/classroom/runs/run-1**", (route) => json(route, { ok: true, run: {
          id: "run-1", name: "S", status: "running", phase: "extract", costUsd: 0,
          createdAt: "2026-08-15T12:00:00.000Z",
        }, artifacts: [] }));
      },
    });
    try {
      await page.getByRole("button", { name: "Atelier", exact: true }).first().click();
      await page.getByRole("button", { name: /Nouvelle session/ }).click();
      await page.getByRole("heading", { name: "Nouvelle session Classroom" }).waitFor({ timeout: 20_000 });

      // Moins de 3 problèmes : refus local, aucune requête.
      await page.locator("#classroom-nproblems").fill("1");
      await page.getByRole("button", { name: "Lancer", exact: true }).click();
      await page.getByText("Le nombre de problèmes doit être au minimum de 3.", { exact: true })
        .waitFor({ timeout: 10_000 });
      assert.equal(created.length, 0);

      // Budget sous le plancher : autre refus, toujours aucune requête.
      await page.locator("#classroom-nproblems").fill("5");
      await page.locator("#classroom-budget").fill("0.05");
      await page.getByRole("button", { name: "Lancer", exact: true }).click();
      await page.getByText("Le budget doit être au minimum de 0,10 $.", { exact: false })
        .waitFor({ timeout: 10_000 });
      assert.equal(created.length, 0);

      // Saisie valide : la requête part avec les valeurs saisies.
      await page.locator("#classroom-budget").fill("0.5");
      await page.getByRole("button", { name: "Lancer", exact: true }).click();
      await page.waitForTimeout(1200);
      assert.equal(created.length, 1);
      assert.equal(created[0].config.nProblems, 5);
      assert.equal(created[0].config.budgetUsd, 0.5);
      assert.deepEqual(created[0].config.teachers, ["claude", "codex", "gemini"]);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — centre de commande (UI historique)", () => {
  it("compte les agents utilisables et neutralise ceux qui ne le sont pas", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (p) => {
        await p.route("**/api/connectors", (route) => json(route, {
          tier2Enabled: false,
          connectors: [
            connector("claude"),
            connector("codex"),
            connector("gemini", { enabled: false }),
            connector("kimi", { health: { ok: false, cooldownUntil: 0, lastCheck: null } }),
          ],
        }));
      },
    });
    try {
      const welcome = page.locator(".cc-welcome");
      await welcome.waitFor({ timeout: 30_000 });

      // 4 connecteurs chargés, 2 seulement utilisables (désactivé et en erreur
      // ne comptent pas).
      assert.equal(await page.locator(".cc-welcome__agent").count(), 4);
      // Au démarrage l'app présélectionne les agents utilisables : 2 sur 4.
      assert.equal(await page.locator(".cc-welcome__count").textContent(), "2 disponibles · 2 sélectionnés");

      // Les cartes non utilisables sont réellement inertes.
      assert.equal(await page.locator('.cc-welcome__agent[data-ai="gemini"]').isDisabled(), true);
      assert.equal(await page.locator('.cc-welcome__agent[data-ai="kimi"]').getAttribute("aria-disabled"), "true");
      assert.equal(await page.locator('.cc-welcome__agent[data-ai="claude"]').getAttribute("aria-disabled"), "false");

      // Tous les sélectionnables étant pris, le bouton propose de tout retirer.
      const all = page.locator(".cc-welcome__all");
      assert.equal(await all.textContent(), "Désélectionner tout");

      // Retirer un agent utilisable met le compteur à jour et rebascule le
      // libellé du bouton global.
      await page.locator('.cc-welcome__agent[data-ai="claude"]').click();
      await page.getByText("2 disponibles · 1 sélectionnés", { exact: true }).waitFor({ timeout: 10_000 });
      assert.equal(await all.textContent(), "Tous les sélectionner");

      await all.click();
      await page.getByText("2 disponibles · 2 sélectionnés", { exact: true }).waitFor({ timeout: 10_000 });
      assert.equal(await all.textContent(), "Désélectionner tout");
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — ordres de travail en tiroir", () => {
  it("restaure le brouillon serveur, s'annonce comme dialogue modal et normalise l'exécuteur", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (p) => {
        await p.route("**/api/settings", (route) => route.request().method() === "GET"
          ? json(route, {
              tier2Enabled: false,
              allowedRoots: ["/tmp/boby-proj-alpha"],
              ollamaModel: "none",
              autoVerify: true,
              port: PORT,
              workOrderDraft: { projectPath: "/tmp/boby-proj-alpha", executor: "codex" },
            })
          : route.continue());
      },
    });
    try {
      await page.getByRole("button", { name: "Work Orders", exact: true }).first().click();
      const drawer = page.getByRole("dialog", { name: "Ordres de travail" });
      await drawer.waitFor({ timeout: 30_000 });

      // Variante tiroir : role=dialog + aria-modal, et la classe de page n'est
      // PAS appliquée.
      assert.equal(await drawer.getAttribute("aria-modal"), "true");
      assert.equal((await drawer.getAttribute("class")).includes("drawer--page"), false);

      // Brouillon serveur restauré : chemin ET exécuteur.
      const pathField = page.locator('input[placeholder="/home/ubuntu/council-chat"]');
      assert.equal(await pathField.inputValue(), "/tmp/boby-proj-alpha");
      const executor = drawer.locator("select").first();
      assert.equal(await executor.inputValue(), "codex");

      // Tout exécuteur inconnu retombe sur claude-code : le sélecteur ne
      // propose que les deux valeurs supportées.
      await executor.selectOption("claude-code");
      assert.equal(await executor.inputValue(), "claude-code");
      assert.deepEqual(
        await executor.locator("option").allTextContents(),
        ["Claude Code", "Codex"],
      );
    } finally {
      await ctx.close();
    }
  });

  it("en pleine page, n'usurpe pas le rôle de dialogue modal", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.route("**/api/settings", (route) => route.request().method() === "GET"
          ? json(route, {
              tier2Enabled: false,
              allowedRoots: ["/tmp/boby-proj-alpha"],
              ollamaModel: "none",
              autoVerify: true,
              port: PORT,
            })
          : route.continue());
      },
    });
    try {
      await page.getByRole("button", { name: "Ordres de travail", exact: true }).first().click();
      const region = page.getByRole("region", { name: "Ordres de travail" });
      await region.waitFor({ timeout: 30_000 });
      // Pleine page : region, pas dialog, et surtout pas aria-modal.
      assert.equal(await region.getAttribute("aria-modal"), null);
      assert.equal((await region.getAttribute("class")).includes("drawer--page"), true);
      assert.equal(await page.getByRole("dialog", { name: "Ordres de travail" }).count(), 0);
    } finally {
      await ctx.close();
    }
  });
});
