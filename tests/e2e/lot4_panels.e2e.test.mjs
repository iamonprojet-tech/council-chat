// LOT 4 — parcours comportementaux des panneaux (projets, catalogue, mémoire,
// studio, ordres de travail). Mocks locaux uniquement : aucun provider,
// aucune clé, aucun appel sortant. Chaque scénario vérifie un effet
// observable non trivial (requête réseau comptée, texte exact affiché,
// libellé de bouton) — jamais une assertion toujours vraie.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { expert, goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8861 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

const CONV = {
  id: "conv-a",
  title: "ConvAlpha",
  mode: "direct",
  context_path: null,
  project_id: null,
  created_at: "2026-08-15T12:00:00.000Z",
  updated_at: "2026-08-15T12:00:00.000Z",
};

function project(overrides = {}) {
  return {
    id: "proj-1",
    name: "Projet Alpha",
    status: "ready",
    template_id: "kimi-web",
    path: "/tmp/boby-proj-alpha",
    root_path: "/tmp/boby-proj-alpha",
    color: "#5b8def",
    created_at: "2026-08-15T12:00:00.000Z",
    updated_at: "2026-08-15T12:00:00.000Z",
    ...overrides,
  };
}

async function mockShell(p, { projects = [project()], conversation = CONV } = {}) {
  const routeProjects = (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const scope = new URL(route.request().url()).searchParams.get("scope");
    return json(route, { projects: scope === "archived" ? [] : projects });
  };
  await p.route("**/api/projects", routeProjects);
  await p.route("**/api/projects?*", routeProjects);
  await p.route("**/api/conversations**", (route) => {
    const url = route.request().url();
    if (route.request().method() !== "GET") return route.continue();
    if (/\/api\/conversations\/?(\?|$)/.test(url)) return json(route, { conversations: [conversation] });
    if (url.includes("/api/conversations/conv-a")) return json(route, { conversation, messages: [] });
    return route.continue();
  });
}

async function openNav(page, name) {
  await goTo(page, name);
  await page.waitForTimeout(400);
}

describe("lot4 — tableau de bord projets", () => {
  it("filtre par statut, affiche le résultat de l'archivage et les détails du projet", async () => {
    const archiveRequests = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p, {
          projects: [
            project(),
            project({ id: "proj-2", name: "Projet Beta", status: "building", path: "/tmp/boby-proj-beta" }),
            project({ id: "proj-3", name: "Projet Gamma", status: "failed", path: "/tmp/boby-proj-gamma" }),
          ],
        });
        await p.route("**/api/projects/proj-1/archive", (route) => {
          archiveRequests.push(route.request().method());
          return archiveRequests.length === 1
            ? json(route, { ok: false, error: "archivage refusé" }, 409)
            : json(route, { ok: true });
        });
        await p.route("**/api/projects/lifecycle/proj-1", (route) =>
          json(route, { ok: true, project: project(), builds: [], reviews: [] }));
      },
    });
    try {
      await openNav(page, "Projets");
      await page.getByText("3 projets affichés").waitFor({ timeout: 20_000 });

      // Filtrer sur "Construction" ne doit garder que Projet Beta dans la liste
      // de cartes (le nom du projet courant reste visible dans l'en-tête).
      const cardList = page.locator('div[class*="grid-cols-1"][class*="lg:grid-cols-3"]').first();
      await page.getByLabel("Filtrer par statut").selectOption("building");
      await page.getByText("1 projet affiché", { exact: false }).waitFor({ timeout: 10_000 });
      assert.equal(await cardList.getByText("Projet Beta", { exact: true }).count(), 1);
      assert.equal(await cardList.getByText("Projet Gamma", { exact: true }).count(), 0);
      await page.getByLabel("Filtrer par statut").selectOption("all");
      await page.getByText("3 projets affichés").waitFor({ timeout: 10_000 });

      // Détails : la requête lifecycle part et le dialogue rend le projet.
      await page.getByRole("button", { name: "Voir détails" }).first().click();
      const detailsDialog = page.getByRole("dialog", { name: "Détails du projet" });
      await detailsDialog.getByText("Projet Alpha", { exact: true }).waitFor({ timeout: 10_000 });
      await detailsDialog.getByRole("button", { name: "Fermer", exact: true }).click();
      await detailsDialog.waitFor({ state: "hidden", timeout: 10_000 });

      // Archivage : premier essai refusé (409), confirmé par le toast exact ;
      // second essai accepté et le compteur de requêtes le prouve.
      await page.getByRole("button", { name: "Archiver le projet Projet Alpha" }).click();
      await page.getByRole("dialog", { name: "Confirmer l'archivage" })
        .getByRole("button", { name: "Archiver", exact: true }).click();
      await page.getByText("archivage refusé", { exact: false }).waitFor({ timeout: 10_000 });
      assert.equal(archiveRequests.length, 1);
      await page.getByRole("button", { name: "Archiver le projet Projet Alpha" }).click();
      await page.getByRole("dialog", { name: "Confirmer l'archivage" })
        .getByRole("button", { name: "Archiver", exact: true }).click();
      await page.waitForTimeout(800);
      assert.equal(archiveRequests.length, 2);
    } finally {
      await ctx.close();
    }
  });

  it("ouvre le vrai journal Mission puis archive et restaure le même Projet", async () => {
    const failedProject = project({
      id: "proj-mission",
      name: "Projet Mission Réversible",
      status: "failed",
    });
    let active = [failedProject];
    let archived = [];
    const archiveBodies = [];
    let restoreAttempts = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p, { projects: active, conversation: { ...CONV, project_id: "proj-1" } });
        await p.route("**/api/projects?*", (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const scope = new URL(route.request().url()).searchParams.get("scope");
          return json(route, { projects: scope === "archived" ? archived : active });
        });
        await p.route("**/api/projects/proj-mission/archive", async (route) => {
          const body = route.request().postDataJSON();
          archiveBodies.push(body);
          if (body.archived) {
            active = [];
            archived = [failedProject];
          } else {
            restoreAttempts += 1;
            if (restoreAttempts === 1) {
              return json(route, { ok: false, error: "restauration refusée" }, 409);
            }
            active = [failedProject];
            archived = [];
          }
          return json(route, { ok: true });
        });
        await p.route("**/api/projects/lifecycle/proj-mission", (route) =>
          json(route, {
            ok: true,
            project: failedProject,
            last_workflow: null,
            latest_mission: {
              id: "engine-run-visible",
              status: "error",
              phase: "execute",
              error: "driver indisponible",
              updated_at: "2026-08-15T12:00:00.000Z",
              log: "Préparation du workspace\nErreur moteur : driver indisponible",
              log_truncated: false,
            },
          }));
      },
    });
    try {
      await openNav(page, "Projets");
      await page.getByText("Projet Mission Réversible", { exact: true }).waitFor({ timeout: 20_000 });

      await page.getByRole("button", { name: "Voir les logs", exact: true }).click();
      const journal = page.getByRole("dialog", { name: "Journal du projet" });
      await journal.getByText("Mission liée", { exact: true }).waitFor({ timeout: 10_000 });
      assert.equal(
        await journal.getByRole("region", { name: "Journal d'exécution" })
          .evaluate((element) => document.activeElement === element),
        true,
      );
      await journal.getByText("driver indisponible", { exact: true }).waitFor({ timeout: 10_000 });
      await journal.getByText("Erreur moteur : driver indisponible", { exact: false }).waitFor({ timeout: 10_000 });
      await journal.getByRole("button", { name: "Fermer", exact: true }).click();

      await page.getByRole("button", { name: "Archiver le projet Projet Mission Réversible" }).click();
      await page.getByRole("dialog", { name: "Confirmer l'archivage" })
        .getByRole("button", { name: "Archiver", exact: true }).click();
      await page.locator(".bclaude__proj").click();
      assert.equal(
        await page.locator(".bclaude__proj-menu").getByText("Projet Mission Réversible", { exact: true }).count(),
        0,
        "le sélecteur global ne doit plus proposer le projet archivé",
      );
      await page.locator(".bclaude__proj").click();
      await page.getByRole("button", { name: "Projets archivés (1)", exact: true }).click();
      await page.getByRole("button", { name: "Restaurer", exact: true }).waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Restaurer", exact: true }).click();
      await page.getByText("restauration refusée", { exact: false }).waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Restaurer", exact: true }).click();
      await page.getByText("1 projet affiché", { exact: false }).waitFor({ timeout: 10_000 });
      await page.locator(".bclaude__proj").click();
      await page.locator(".bclaude__proj-menu")
        .getByText("Projet Mission Réversible", { exact: true })
        .waitFor({ timeout: 10_000 });

      assert.deepEqual(archiveBodies, [{ archived: true }, { archived: false }, { archived: false }]);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot4 — catalogue de connecteurs", () => {
  it("filtre par catégorie et affiche le vide de recherche exact", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => { await mockShell(p); },
    });
    try {
      await openNav(page, "Catalogue");
      const search = page.getByLabel("Rechercher un connecteur");
      await search.waitFor({ timeout: 20_000 });
      assert.equal(await page.getByText("GitHub", { exact: true }).count(), 1);

      await page.getByRole("button", { name: "Communication", exact: true }).click();
      await page.waitForTimeout(300);
      assert.equal(await page.getByText("GitHub", { exact: true }).count(), 0);

      await page.getByRole("button", { name: "Tous", exact: true }).click();
      await page.waitForTimeout(300);
      assert.equal(await page.getByText("GitHub", { exact: true }).count(), 1);

      await search.fill("zzz-aucun-connecteur-de-ce-nom");
      await page.getByText("Aucun résultat pour cette recherche.", { exact: true }).waitFor({ timeout: 10_000 });
      await search.fill("");
      await page.locator("summary").filter({ hasText: "Pas encore disponible" }).click();
      await page.getByText("GitHub", { exact: true }).waitFor({ timeout: 10_000 });
    } finally {
      await ctx.close();
    }
  });
});

describe("lot4 — mémoire projet V2", () => {
  it("cherche avec source, affiche un résultat exact et compte la réindexation", async () => {
    const searchUrls = [];
    let reindexCalls = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p, { conversation: { ...CONV, project_id: "proj-1" } });
        await p.route("**/api/memory/v2/search**", (route) => {
          searchUrls.push(route.request().url());
          return json(route, {
            results: [{
              id: "m1", source: "conversation", source_path: "", title: "Note alpha",
              content_preview: "extrait alpha", priority_boost: 0, source_ts: "2026-08-15T12:00:00.000Z",
              indexed_at: "2026-08-15T12:00:00.000Z", score: 0.9, bm25: 0.5, recency: 0.4,
            }],
          });
        });
        await p.route("**/api/memory/v2/reindex", (route) => {
          reindexCalls += 1;
          return reindexCalls === 1
            ? json(route, { ok: false, error: "réindexation refusée" }, 500)
            : json(route, { ok: true, indexed: 3 });
        });
      },
    });
    try {
      await expert(page);
      await openNav(page, "Mémoire");
      await page.getByLabel("Rechercher dans la mémoire").fill("alpha");
      await page.getByRole("button", { name: "Chercher", exact: true }).click();
      await page.getByText("Note alpha", { exact: true }).waitFor({ timeout: 10_000 });
      assert.equal(searchUrls.length, 1);
      assert.match(searchUrls[0], /q=alpha/);
      assert.doesNotMatch(searchUrls[0], /source=/);

      await page.getByLabel("Filtrer par source").selectOption("code");
      await page.getByRole("button", { name: "Chercher", exact: true }).click();
      await page.waitForTimeout(600);
      assert.equal(searchUrls.length, 2);
      assert.match(searchUrls[1], /source=code/);

      const reindex = page.getByRole("button", { name: "Relire les projets", exact: true });
      await reindex.click();
      await page.getByText("HTTP 500", { exact: false }).waitFor({ timeout: 10_000 });
      assert.equal(reindexCalls, 1);
      await reindex.click();
      await page.waitForTimeout(800);
      assert.equal(reindexCalls, 2);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot4 — dev studio", () => {
  it("chaque onglet déclenche sa requête et change la surface affichée", async () => {
    const requests = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p, { conversation: { ...CONV, project_id: "proj-1" } });
        await p.addInitScript(() => localStorage.setItem("boby.currentProjectId", "proj-1"));
        p.on("request", (r) => requests.push(`${r.method()} ${new URL(r.url()).pathname}`));
        await p.route("**/api/engine/runs**", (route) => json(route, { ok: true, runs: [] }));
        await p.route("**/api/projects/proj-1/memory**", (route) =>
          json(route, { ok: true, items: [], total: 0 }));
        await p.route("**/api/projects/proj-1/editor/tree**", (route) => json(route, { ok: true, tree: [] }));
        await p.route("**/api/projects/proj-1/editor/proposals**", (route) => json(route, { proposals: [] }));
      },
    });
    try {
      await openNav(page, "Studio");
      const surface = page.locator(".dev-studio__surface");
      const tabs = page.locator("nav.dev-studio__tabs button");
      assert.equal(await tabs.count(), 4);

      requests.length = 0;
      await tabs.filter({ hasText: "Missions" }).click();
      await page.waitForTimeout(600);
      assert.equal(await surface.getAttribute("data-studio-tab"), "missions");
      assert.ok(requests.some((r) => r.includes("/api/engine/runs")), requests.join(","));

      requests.length = 0;
      await tabs.filter({ hasText: "Mémoire" }).click();
      await page.waitForTimeout(600);
      assert.equal(await surface.getAttribute("data-studio-tab"), "memory");
      assert.ok(requests.some((r) => r.includes("/api/projects/proj-1/memory")), requests.join(","));

      requests.length = 0;
      await tabs.filter({ hasText: "Outils" }).click();
      await page.waitForTimeout(400);
      assert.equal(await surface.getAttribute("data-studio-tab"), "tools");
      await page.getByText("Outils de la mission", { exact: true }).waitFor({ timeout: 10_000 });

      requests.length = 0;
      await tabs.filter({ hasText: "Code" }).click();
      await page.waitForTimeout(600);
      assert.equal(await surface.getAttribute("data-studio-tab"), "code");
      assert.ok(requests.some((r) => r.includes("/api/projects/proj-1/editor/tree")), requests.join(","));
    } finally {
      await ctx.close();
    }
  });
});

describe("lot4 — ordres de travail", () => {
  it("refuse puis génère un ordre de travail avec un dossier autorisé", async () => {
    let generateCalls = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        // Sans projet mocké, le boot associe correctement CONV (project_id
        // null) et évite la création silencieuse d'une conversation réelle
        // côté serveur laboratoire.
        await mockShell(p, { projects: [] });
        await p.route("**/api/settings", (route) =>
          route.request().method() === "GET"
            ? json(route, {
                tier2Enabled: false,
                allowedRoots: ["/tmp/boby-proj-alpha"],
                autoVerify: true,
                port: 8861,
              })
            : route.continue());
        await p.route("**/api/workorder", (route) => {
          if (route.request().method() !== "POST") return route.continue();
          generateCalls += 1;
          return generateCalls === 1
            ? json(route, { ok: false, errors: ["génération refusée par le serveur"] }, 400)
            : json(route, {
                ok: true,
                row: { id: "wo-1", status: "draft", conversation_id: CONV.id },
                workOrder: {
                  project_name: "Projet Alpha",
                  project_path: "/tmp/boby-proj-alpha",
                  goal: "objectif de test lot4",
                  executor: "claude-code",
                  tasks: ["écrire un test"],
                  constraints: [],
                  files_to_create: [],
                  files_to_modify: [],
                  acceptance_criteria: [],
                  risk_level: "low",
                  requires_human_approval: true,
                },
              });
        });
      },
    });
    try {
      await openNav(page, "Ordres de travail");
      const generateButton = page.getByRole("button", { name: "Générer l'ordre de travail", exact: true });
      await generateButton.waitFor({ timeout: 20_000 });
      // Sans dossier projet cible saisi, la génération reste bloquée avec un
      // message précis même si un dossier autorisé existe côté serveur.
      assert.equal(await generateButton.getAttribute("title"), "Choisis un dossier projet cible");

      const pathField = page.getByRole("textbox", { name: "Dossier projet cible (project_path)" });
      await pathField.fill("/tmp/boby-proj-alpha");
      assert.equal(await generateButton.getAttribute("title"), null);
      await generateButton.click();
      await page.getByText("génération refusée par le serveur", { exact: true }).first().waitFor({ timeout: 15_000 });
      assert.equal(generateCalls, 1);

      await generateButton.click();
      // Succès : le wizard avance à l'étape Approbation (bouton "Approuver").
      await page.getByRole("button", { name: "Approuver", exact: true }).waitFor({ timeout: 15_000 });
      assert.equal(generateCalls, 2);
    } finally {
      await ctx.close();
    }
  });
});
