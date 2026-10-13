import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

function json(route, status, body) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function installEditorRoutes(page, options = {}) {
  const writes = [];
  const files = {
    "src/app.ts": "export const app = 'boby';\n",
    "src/other.ts": "export const other = 2;\n",
    "src/error.ts": "",
  };
  await page.route(/\/api\/editor\/tree(?:\?|$)/, (route) => json(route, 200, {
    tree: [{
      name: "src",
      path: "src",
      type: "dir",
      children: Object.keys(files).map((path) => ({
        name: path.slice(4), path, type: "file",
      })),
    }],
  }));
  await page.route(/\/api\/editor\/file(?:\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push(body);
      return options.failSave
        ? json(route, 503, { error: "stockage indisponible" })
        : json(route, 200, { ok: true });
    }
    const path = new URL(request.url()).searchParams.get("path") ?? "";
    if (path === options.readErrorPath) return json(route, 502, { error: "lecture impossible" });
    return json(route, 200, { content: files[path] ?? "" });
  });
  await page.route(/\/api\/editor\/ai-edit(?:\?|$)/, (route) => options.failAi
    ? json(route, 502, { error: "IA indisponible" })
    : json(route, 200, { edited: "export const app = 'boby-monstre';\n" }));
  return writes;
}

async function openStudio(page) {
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("heading", { name: "Studio de mission", level: 1 }).waitFor();
}

before(async () => {
  harness = await startHarness({ port: 8816 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("BOBY DEV OS — Studio de mission", () => {
  it("réunit Code, Missions, Mémoire et Outils sans inventer leur disponibilité", async () => {
    const { ctx, page } = await harness.newPage();
    const crashes = [];
    page.on("pageerror", (error) => crashes.push(String(error)));
    try {
      await openStudio(page);

      const signals = await page.locator(".dev-studio__signal").allTextContents();
      assert.equal(signals.length, 3);
      assert.ok(signals.some((text) => /Projet de conversation/.test(text)));
      assert.ok(signals.some((text) => /WebSocket/.test(text)));
      assert.ok(signals.some((text) => /Agents utilisables/.test(text)));
      assert.equal(await page.getByText("Contrôle humain requis", { exact: true }).count(), 1);
      assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);

      assert.match(await page.getByRole("note").innerText(), /Workspace éditeur isolé/i);

      await page.getByRole("button", { name: /^Mémoire Conserver/ }).click();
      await page.getByRole("heading", { name: "Aucun projet lié à cette conversation", level: 2 }).waitFor();

      await page.getByRole("button", { name: /^Missions Planifier/ }).click();
      await page.getByRole("heading", { name: /Moteur — Missions/, level: 2 }).waitFor();
      assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);

      await page.getByRole("button", { name: /^Outils Activer/ }).click();
      await page.getByRole("heading", { name: "Outils de la mission", level: 2 }).waitFor();
      await page.getByText(/désactivé par défaut/i).waitFor();
      assert.match(await page.locator(".dev-studio__tools").innerText(), /désactivé par défaut/i);
      assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
      assert.deepEqual(crashes, []);
    } finally {
      await ctx.close();
    }
  });

  it("protège un fichier modifié et rend l'arborescence utilisable au clavier", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => { await installEditorRoutes(target); },
    });
    try {
      await openStudio(page);
      const first = page.getByRole("button", { name: "app.ts", exact: true });
      await first.focus();
      await page.keyboard.press("Enter");
      const editor = page.getByRole("textbox", { name: "Éditeur de code — src/app.ts" });
      await editor.waitFor();
      await editor.fill("export const app = 'modifié';\n");

      await page.getByRole("button", { name: "other.ts", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Abandonner les modifications ?" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      assert.equal(await editor.inputValue(), "export const app = 'modifié';\n");

      await page.getByRole("button", { name: "other.ts", exact: true }).click();
      await dialog.getByRole("button", { name: "Abandonner et ouvrir" }).click();
      const otherEditor = page.getByRole("textbox", { name: "Éditeur de code — src/other.ts" });
      await otherEditor.waitFor();
      assert.equal(await otherEditor.inputValue(), "export const other = 2;\n");
    } finally {
      await ctx.close();
    }
  });

  it("sépare proposition IA et écriture disque", async () => {
    let writes = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => { writes = await installEditorRoutes(target); },
    });
    try {
      await openStudio(page);
      await page.getByRole("button", { name: "app.ts", exact: true }).click();
      await page.getByRole("textbox", { name: "IA boby — édite ce fichier" }).fill("Rends Boby extraordinaire");
      await page.getByRole("button", { name: "Demander à l'IA" }).click();
      await page.getByText(/Proposition IA prête/).waitFor();
      await page.getByRole("button", { name: "Appliquer" }).click();
      assert.equal(writes.length, 0, "Appliquer ne doit pas écrire le fichier");
      assert.equal(
        await page.getByRole("textbox", { name: "Éditeur de code — src/app.ts" }).inputValue(),
        "export const app = 'boby-monstre';\n",
      );

      await page.getByRole("button", { name: "Sauver" }).click();
      await page.getByText("Sauvé : src/app.ts", { exact: true }).waitFor();
      assert.deepEqual(writes, [{ path: "src/app.ts", content: "export const app = 'boby-monstre';\n" }]);
    } finally {
      await ctx.close();
    }
  });

  it("affiche les erreurs de lecture, d'IA et de sauvegarde sans faux succès", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await installEditorRoutes(target, { readErrorPath: "src/error.ts", failAi: true, failSave: true });
      },
    });
    try {
      await openStudio(page);
      await page.getByRole("button", { name: "error.ts", exact: true }).click();
      await page.getByText(/Ouverture KO : lecture impossible/).waitFor();

      await page.getByRole("button", { name: "app.ts", exact: true }).click();
      const editor = page.getByRole("textbox", { name: "Éditeur de code — src/app.ts" });
      await editor.fill("modification non sauvée");
      await page.getByRole("button", { name: "Sauver" }).click();
      await page.getByText(/Sauvegarde KO : stockage indisponible/).waitFor();
      assert.equal(await page.getByText(/Sauvé : src\/app.ts/).count(), 0);

      await page.getByRole("textbox", { name: "IA boby — édite ce fichier" }).fill("Modifie");
      await page.getByRole("button", { name: "Demander à l'IA" }).click();
      await page.getByText(/IA KO : IA indisponible/).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("branche la mémoire sur un vrai projet isolé", async () => {
    const projectName = "Studio mémoire E2E";
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        const response = await target.request.post(`${harness.baseUrl}/api/projects`, {
          data: { name: projectName },
        });
        assert.ok([200, 201].includes(response.status()), `création projet HTTP ${response.status()}`);
        const created = await response.json();
        const projectId = created.project?.id ?? created.id;
        assert.ok(projectId);
        await target.addInitScript((id) => localStorage.setItem("boby.currentProjectId", id), projectId);
      },
    });
    try {
      await openStudio(page);
      assert.match(await page.locator(".dev-studio__signals").innerText(), new RegExp(projectName));
      await page.getByRole("button", { name: /^Mémoire Conserver/ }).click();
      await page.getByRole("heading", { name: "Mémoire projet", level: 2 }).waitFor();
      await page.getByRole("button", { name: "+ Ajouter" }).click();
      await page.getByRole("textbox", { name: "Titre de la nouvelle mémoire" }).fill("Décision de test");
      await page.getByRole("textbox", { name: "Contenu de la nouvelle mémoire" }).fill("Toujours relire avant écriture.");
      await page.getByRole("button", { name: "Créer (active)" }).click();
      await page.getByText("Décision de test", { exact: true }).waitFor();
      await page.getByRole("textbox", { name: "Rechercher dans la mémoire du projet" }).fill("Toujours relire");
      await page.getByText("Décision de test", { exact: true }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("ne ferme pas le formulaire sans création persistée et rend les erreurs visibles", async () => {
    let projectId = "";
    let createAttempts = 0;
    let items = [];
    let releaseInitialLoad = () => {};
    const initialLoadGate = new Promise((resolve) => { releaseInitialLoad = resolve; });
    let markInitialLoadCompleted = () => {};
    const initialLoadCompleted = new Promise((resolve) => { markInitialLoadCompleted = resolve; });
    let initialLoadPending = true;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        const response = await target.request.post(`${harness.baseUrl}/api/projects`, {
          data: { name: "Studio mémoire erreurs E2E" },
        });
        assert.ok([200, 201].includes(response.status()), `création projet HTTP ${response.status()}`);
        const created = await response.json();
        projectId = created.project?.id ?? created.id;
        assert.ok(projectId);
        await target.addInitScript((id) => localStorage.setItem("boby.currentProjectId", id), projectId);

        await target.route(/\/api\/projects\/[^/]+\/memory(?:\?|$)/, async (route) => {
          const request = route.request();
          if (request.method() === "POST") {
            createAttempts += 1;
            const body = request.postDataJSON();
            const createdItem = {
              id: "memory-persisted", project_id: projectId,
              kind: body.kind, title: body.title, content: body.content,
              source_type: "manual", source_id: null, confidence: 1,
              status: "active", supersedes_id: null,
              created_at: "2026-09-02T00:00:00.000Z", updated_at: "2026-09-02T00:00:00.000Z",
              last_used_at: null,
            };
            if (createAttempts === 1) return json(route, 200, { ...createdItem, source_id: 42 });
            if (createAttempts === 2) return json(route, 200, { ...createdItem, supersedes_id: 42 });
            if (createAttempts === 3) return json(route, 200, { ...createdItem, confidence: 2 });
            if (createAttempts === 4) return json(route, 503, { error: "stockage mémoire indisponible" });
            items = [createdItem];
            return json(route, 200, createdItem);
          }
          const wasInitialLoad = initialLoadPending;
          if (initialLoadPending) {
            initialLoadPending = false;
            await initialLoadGate;
          }
          const url = new URL(request.url());
          const source = url.searchParams.get("source");
          const kind = url.searchParams.get("kind");
          await json(route, 200, {
            items: items.filter((item) =>
              (!source || item.source_type === source) && (!kind || item.kind === kind)),
          });
          if (wasInitialLoad) markInitialLoadCompleted();
        });
      },
    });
    try {
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(String(error)));
      await openStudio(page);
      await page.getByRole("button", { name: /^Mémoire Conserver/ }).click();
      await page.getByRole("heading", { name: "Mémoire projet", level: 2 }).waitFor();
      await page.getByRole("button", { name: "+ Ajouter" }).click();
      const title = page.getByRole("textbox", { name: "Titre de la nouvelle mémoire" });
      const content = page.getByRole("textbox", { name: "Contenu de la nouvelle mémoire" });
      await title.fill("Décision persistante");
      await content.fill("Ne fermer qu'après une réponse de création valide.");

      await page.getByRole("button", { name: "Créer (active)" }).click();
      const invalidResponse = page.getByRole("alert").filter({ hasText: /réponse de création invalide/i });
      await invalidResponse.waitFor();
      assert.equal(await title.inputValue(), "Décision persistante", "le formulaire doit rester ouvert");
      releaseInitialLoad();
      await initialLoadCompleted;
      assert.equal(await invalidResponse.count(), 1, "un GET de fond tardif ne doit pas effacer l'erreur de création");

      await page.getByRole("button", { name: "Créer (active)" }).click();
      await invalidResponse.waitFor();
      assert.equal(await title.inputValue(), "Décision persistante", "un supersedes_id invalide doit garder le formulaire");

      await page.getByRole("button", { name: "Créer (active)" }).click();
      await invalidResponse.waitFor();
      assert.equal(await title.inputValue(), "Décision persistante", "une confidence hors bornes doit garder le formulaire");

      await page.getByRole("button", { name: "Créer (active)" }).click();
      await page.getByRole("alert").filter({ hasText: /503.*stockage mémoire indisponible/i }).waitFor();
      assert.equal(await title.inputValue(), "Décision persistante", "un échec HTTP ne doit pas fermer le formulaire");

      await page.getByRole("button", { name: "Créer (active)" }).click();
      await page.getByText("Décision persistante", { exact: true }).waitFor();
      assert.equal(await title.count(), 0, "le formulaire ne ferme qu'après création valide");
      assert.equal(items.length, 1, "le double local persiste exactement une entrée");
      assert.equal(createAttempts, 5);
      assert.deepEqual(pageErrors, [], "un faux 2xx ne doit jamais atteindre le rendu");

      const sourceFilter = page.getByLabel("Filtrer la mémoire par source");
      await sourceFilter.selectOption("manual");
      await page.getByLabel("Filtrer la mémoire par type").selectOption("decision");
      await page.getByText("Décision persistante", { exact: true }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("compte uniquement les agents réellement sélectionnables", async () => {
    const now = Date.now();
    const base = {
      tier: 1, kind: "test", experimental: false, requiresManualLogin: false,
      supportsGroupDebate: true, supportsStreaming: true,
    };
    const connectors = [
      { ...base, id: "ready", displayName: "Ready", enabled: true, health: { ok: true } },
      { ...base, id: "disabled", displayName: "Disabled", enabled: false, health: { ok: true } },
      { ...base, id: "cooldown", displayName: "Cooldown", enabled: true, health: { ok: true, cooldownUntil: now + 60_000 } },
      { ...base, id: "unknown", displayName: "Unknown", enabled: true, health: null },
    ];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await target.route(/\/api\/connectors(?:\?|$)/, (route) => json(route, 200, { connectors, tier2Enabled: true }));
      },
    });
    try {
      await openStudio(page);
      assert.match(await page.locator(".dev-studio__signals").innerText(), /1\/4 utilisables/);
    } finally {
      await ctx.close();
    }
  });

  for (const width of [420, 1024, 1280]) {
    it(`reste utilisable à ${width}px`, async () => {
      const { ctx, page } = await harness.newPage({ width, height: 820 });
      try {
        if (width <= 900) await page.locator(".bclaude__menu-btn").click();
        await openStudio(page);
        await page.getByText("Contrôle humain requis", { exact: true }).waitFor();
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        assert.ok(overflow <= 1, `débordement horizontal de ${overflow}px`);
        const toolsTab = width <= 760
          ? page.getByRole("button", { name: "Outils", exact: true })
          : page.getByRole("button", { name: /^Outils Activer/ });
        const tabState = await toolsTab.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            display: style.display,
            visibility: style.visibility,
            width: rect.width,
            left: rect.left,
            right: rect.right,
            viewport: innerWidth,
          };
        });
        assert.ok(
          tabState.display !== "none" && tabState.visibility !== "hidden" && tabState.width > 0 &&
            tabState.left >= 0 && tabState.right <= tabState.viewport + 1,
          `onglet Outils inaccessible : ${JSON.stringify(tabState)}`,
        );
        await toolsTab.click();
        await page.getByRole("heading", { name: "Outils de la mission", level: 2 }).waitFor();
        if (width <= 900) {
          const codeTab = page.getByRole("button", { name: "Code", exact: true });
          await codeTab.click();
          const code = page.getByRole("textbox", { name: /Éditeur de code/ });
          const assistant = page.getByRole("textbox", { name: "IA boby — édite ce fichier" });
          await code.scrollIntoViewIfNeeded();
          await assistant.scrollIntoViewIfNeeded();
          assert.ok(await code.isVisible(), "éditeur inaccessible en mobile");
          assert.ok(await assistant.isVisible(), "panneau IA inaccessible en mobile");
          const surface = await page.locator('.dev-studio__surface[data-studio-tab="code"]').evaluate((element) => ({
            clientHeight: element.clientHeight,
            scrollHeight: element.scrollHeight,
            overflowY: getComputedStyle(element).overflowY,
          }));
          assert.ok(surface.scrollHeight > surface.clientHeight, `surface non déroulable : ${JSON.stringify(surface)}`);
          assert.ok(["auto", "scroll"].includes(surface.overflowY), `overflow inattendu : ${surface.overflowY}`);
        }
      } finally {
        await ctx.close();
      }
    });
  }
});
