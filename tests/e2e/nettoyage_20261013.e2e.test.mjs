// Nettoyage du 13 octobre 2026 : preuves navigateur contre le vrai serveur de
// laboratoire (SQLite jetable). Arrêt d'urgence de l'autonomie depuis le
// cockpit.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8874 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

// v3 : l'arrêt d'urgence se demande par le menu « Plus d’actions » du pied (« Tout arrêter »),
// et une fois posé, un bandeau propose « Lever l’arrêt ».
const stopDialog = (page) => page.getByRole("dialog", { name: "Tout arrêter ?" });
const liftDialog = (page) => page.getByRole("dialog", { name: "Lever l’arrêt d’urgence ?" });
const lift = (page) => page.getByRole("button", { name: "Lever l’arrêt" });
async function openStop(page, item = /Tout arrêter/) {
  await page.getByRole("button", { name: "Plus d’actions" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

async function haltedOnServer(page) {
  return page.evaluate(async () => (await (await fetch("/api/autonomy/status")).json()).halted);
}

describe("arrêt d'urgence de l'autonomie", () => {
  it("demande confirmation, pose puis lève le kill switch serveur", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.getByRole("button", { name: "Plus d’actions" }).waitFor({ timeout: 20_000 });

      // Annuler ne pose rien.
      await openStop(page);
      const dialog = stopDialog(page);
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      assert.equal(await dialog.count(), 0);
      assert.equal(await haltedOnServer(page), false);

      // Confirmer pose le halt côté serveur.
      await openStop(page);
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await haltedOnServer(page), true);
      const resume = lift(page);
      await resume.waitFor();

      // L'état survit au rechargement : il vient du serveur.
      await page.reload({ waitUntil: "networkidle" });
      await resume.waitFor({ timeout: 20_000 });

      // Lever l'arrêt exige aussi une confirmation.
      await resume.click();
      const confirmLift = liftDialog(page);
      await confirmLift.getByRole("button", { name: "Lever l’arrêt" }).click();
      await confirmLift.waitFor({ state: "detached" });
      assert.equal(await haltedOnServer(page), false);
      await page.getByRole("button", { name: "Plus d’actions" }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("se resynchronise sur l'état serveur modifié ailleurs (Telegram, autre onglet)", async () => {
    const { ctx, page } = await harness.newPage();
    const setHalt = (halt) => page.evaluate(async (value) => {
      await fetch("/api/autonomy/halt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ halt: value }),
      });
    }, halt);
    try {
      await page.getByRole("button", { name: "Plus d’actions" }).waitFor({ timeout: 20_000 });
      // Posé ailleurs : le clic relit l'état et propose de LEVER l'arrêt.
      await setHalt(true);
      await openStop(page, /Lever l’arrêt/);
      await liftDialog(page).waitFor({ timeout: 10_000 });
      await liftDialog(page).getByRole("button", { name: "Annuler" }).click();
      // Levé ailleurs : le clic relit l'état et propose de nouveau l'arrêt.
      await setHalt(false);
      await openStop(page);
      await stopDialog(page).waitFor({ timeout: 10_000 });
    } finally {
      await setHalt(false);
      await ctx.close();
    }
  });

  it("garde l'action confirmée même si le polling voit l'état changer", async () => {
    const bodies = [];
    let loseResponse = true;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await target.clock.install();
        await target.route("**/api/autonomy/halt", async (route) => {
          bodies.push(route.request().postDataJSON());
          const response = await route.fetch();
          if (loseResponse) {
            // Arrêt appliqué côté serveur, mais réponse perdue pour le client.
            loseResponse = false;
            return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "réponse perdue" }) });
          }
          return route.fulfill({ response });
        });
      },
    });
    try {
      await openStop(page);
      const dialog = stopDialog(page);
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.getByRole("alert").filter({ hasText: /arrêt non confirmé/i }).waitFor();
      assert.equal(await haltedOnServer(page), true);

      // Le polling relit « halted: true » : le dialogue ouvert ne doit pas
      // basculer en « lever l'arrêt ».
      await page.clock.runFor(31_000);
      await page.waitForTimeout(300);
      assert.equal(await dialog.count(), 1);
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(bodies, [{ halt: true }, { halt: true }]);
      assert.equal(await haltedOnServer(page), true);
    } finally {
      await page.evaluate(() => fetch("/api/autonomy/halt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ halt: false }),
      }));
      await ctx.close();
    }
  });

  it("une lecture d'état bloquée n'empêche pas l'arrêt : repli sur « Tout arrêter »", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        // La lecture d'état ne répond jamais.
        await target.route("**/api/autonomy/status", () => new Promise(() => {}));
      },
    });
    try {
      await openStop(page);
      const dialog = stopDialog(page);
      await dialog.waitFor({ timeout: 10_000 });
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.waitFor({ state: "detached" });
      await page.unroute("**/api/autonomy/status");
      assert.equal(await haltedOnServer(page), true);
    } finally {
      await page.evaluate(() => fetch("/api/autonomy/halt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ halt: false }),
      }));
      await ctx.close();
    }
  });

  it("un POST d'arrêt bloqué rend la main avec un arrêt non confirmé", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await target.route("**/api/autonomy/halt", () => new Promise(() => {}));
      },
    });
    try {
      await openStop(page);
      const dialog = stopDialog(page);
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.getByRole("alert").filter({ hasText: /arrêt non confirmé/i }).waitFor({ timeout: 15_000 });
      // Le dialogue redevient utilisable : réessayer ou annuler.
      assert.equal(await dialog.getByRole("button", { name: "Tout arrêter" }).isDisabled(), false);
      assert.equal(await dialog.getByRole("button", { name: "Annuler" }).isDisabled(), false);
    } finally {
      await ctx.close();
    }
  });

  it("conserve le dialogue si le serveur confirme l’état opposé à la demande", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: target => target.route("**/api/autonomy/halt", route =>
        route.fulfill({ json: { ok: true, halted: false } })),
    });
    try {
      await openStop(page);
      const dialog = stopDialog(page);
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.getByRole("alert").waitFor({ timeout: 5000 });
      assert.equal(await dialog.getByRole("button", { name: "Tout arrêter" }).isEnabled(), true);
      assert.equal(await haltedOnServer(page), false);
    } finally { await ctx.close(); }
  });

  it("affiche l'échec serveur dans le dialogue sans fermer", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await target.route("**/api/autonomy/halt", (route) =>
          route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "panne simulée" }) }));
      },
    });
    try {
      await openStop(page);
      const dialog = stopDialog(page);
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.getByRole("alert").filter({ hasText: /arrêt non confirmé/i }).waitFor();
      assert.equal(await haltedOnServer(page), false);
    } finally {
      await ctx.close();
    }
  });
});

describe("graphique Usage 7j — ligne de budget", () => {
  it("trace le plafond quotidien serveur, pas la limite d'alerte locale", async () => {
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (target) => {
        await target.addInitScript(() => localStorage.setItem("boby.dailyBudget", "9.75"));
      },
    });
    try {
      const line = page.locator(".cc-card--usage .cc-usage__budget");
      // Ligne horizontale d'épaisseur nulle : présente mais « invisible » pour Playwright.
      await line.waitFor({ state: "attached", timeout: 20_000 });
      // Laboratoire sans BOBY_DAILY_BUDGET_USD : défaut serveur de 5 USD.
      assert.match(
        await line.locator("title").textContent(),
        /^Plafond quotidien des agents \(serveur\) : \$5\.00 — dépensé aujourd'hui par les agents : /,
      );
    } finally {
      await ctx.close();
    }
  });

  it("ne trace aucune ligne quand le plafond serveur est désactivé (0)", async () => {
    const days = Array.from({ length: 7 }, (_, i) => ({ date: `2026-10-0${i + 1}`, estimatedUsd: i === 6 ? 0.5 : 0 }));
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (target) => {
        await target.route("**/api/usage/costs", (route) => route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            basis: "persisted_messages_estimate_v1",
            timezone: "UTC",
            days,
            totalEstimatedUsd: 0.5,
            dailyBudgetUsd: 0,
            agentCostsUsd: [0, 0, 0, 0, 0, 0, 9],
          }),
        }));
      },
    });
    try {
      const card = page.locator(".cc-card--usage");
      await card.getByText(/^0,50\s+\$ estimé$/).waitFor({ timeout: 20_000 });
      assert.equal(await card.locator(".cc-usage__budget").count(), 0);
      // Sans plafond, aucune barre n'est marquée comme dépassement.
      assert.equal(await card.locator('rect[fill="rgba(248, 113, 113, 0.7)"]').count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("marque le dépassement selon la dépense des agents, pas l'usage des conversations", async () => {
    const days = Array.from({ length: 7 }, (_, i) => ({ date: `2026-10-0${i + 1}`, estimatedUsd: i === 5 ? 3 : i === 6 ? 0.5 : 0 }));
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (target) => {
        await target.route("**/api/usage/costs", (route) => route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            basis: "persisted_messages_estimate_v1",
            timezone: "UTC",
            days,
            totalEstimatedUsd: 3.5,
            dailyBudgetUsd: 2,
            // Aujourd'hui, jobs et routines ont épuisé le plafond ; hier, non.
            agentCostsUsd: [0, 0, 0, 0, 0, 0.1, 2.4],
          }),
        }));
      },
    });
    try {
      const card = page.locator(".cc-card--usage");
      await card.getByText(/^3,50\s+\$ estimé$/).waitFor({ timeout: 20_000 });
      const fills = await card.locator("rect").evaluateAll((rects) => rects.map((r) => r.getAttribute("fill")));
      assert.equal(fills[5], "rgba(129, 140, 248, 0.45)", "hier : usage conversation 3 $ > plafond, mais agents sous le plafond");
      assert.equal(fills[6], "rgba(248, 113, 113, 0.7)", "aujourd'hui : plafond agents épuisé");
      assert.match(await card.locator(".cc-usage__budget title").textContent(), /dépensé aujourd'hui par les agents : \$2\.40/);
    } finally {
      await ctx.close();
    }
  });
});

describe("modes : palette ⌘K et encart Boss alignés sur le comportement réel", () => {
  it("la palette propose exactement les modes du sélecteur, sans Groupe", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "Palette de commandes" });
      await palette.waitFor({ timeout: 20_000 });
      await palette.locator("input.cc-palette-input").fill("Mode ");
      const labels = (await palette.locator(".cc-palette-item").allInnerTexts())
        .map((text) => text.split("\n").find((line) => line.startsWith("Mode ")))
        .filter(Boolean);
      assert.deepEqual(labels, [
        "Mode boby choisit",
        "Mode Chacun répond",
        "Mode Débat",
        "Mode Discussion",
        "Mode Tâche autonome",
        "Mode Projet",
      ]);
    } finally {
      await ctx.close();
    }
  });

  it("l'encart Boss décrit le vrai choix du chef et des auditeurs", async () => {
    const conversation = {
      id: "conv-boss",
      title: "Ancienne conversation Boss",
      mode: "boss",
      context_path: null,
      project_id: null,
      archived_at: null,
      created_at: "2026-10-01T12:00:00.000Z",
      updated_at: "2026-10-01T12:00:00.000Z",
    };
    const { ctx, page } = await harness.newPage({
      path: "/?ui=legacy",
      readySelector: ".cc-shell",
      beforeGoto: async (target) => {
        await target.route("**/api/conversations**", (route) => {
          if (route.request().method() !== "GET") return route.fallback();
          const url = new URL(route.request().url());
          if (url.pathname === `/api/conversations/${conversation.id}`) {
            return route.fulfill({ json: { conversation, messages: [] } });
          }
          if (url.pathname === "/api/conversations") {
            return route.fulfill({ json: { conversations: url.searchParams.get("scope") === "archived" ? [] : [conversation] } });
          }
          return route.fallback();
        });
      },
    });
    try {
      await page.getByText(conversation.title).first().click();
      const encart = page.locator(".field").filter({ hasText: "Mode Boss" });
      await encart.waitFor({ timeout: 20_000 });
      const text = (await encart.innerText()).replace(/\s+/g, " ");
      assert.match(text, /Chef : le chef configuré côté serveur \(Claude par défaut\) s'il est sélectionné et disponible, sinon Claude, Codex puis Gemini, sinon le premier participant disponible\./);
      assert.match(text, /auditeurs \(5 par défaut, 8 au plus\)/);
      assert.doesNotMatch(text, /1er participant sélectionné est chef/);
      assert.doesNotMatch(text, /configuré dans Settings/);
    } finally {
      await ctx.close();
    }
  });
});
