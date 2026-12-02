// LOT 8 — parcours « projets, workflow, mémoire ».
//
// Chaque scénario exerce un comportement observable du produit : un compteur
// de requêtes réseau, un texte exact rendu, l'état `disabled` d'un bouton.
// Aucun mock ne prétend prouver un comportement serveur : les routes
// interceptées ne servent qu'à placer l'UI dans l'état à vérifier.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { expert, goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8870 });
}, { timeout: 240_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("lot8 — archivage réversible visible d'un projet", () => {
  it("archive puis restaure la même carte depuis le tableau de bord", async () => {
    let active = [project({ id: "proj-archive", name: "Projet Réversible" })];
    let archived = [];
    const decisions = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p, { projects: active });
        await p.route(/\/api\/projects(?:\?.*)?$/, (route) => {
          if (route.request().method() !== "GET") return route.continue();
          const scope = new URL(route.request().url()).searchParams.get("scope");
          return json(route, { projects: scope === "archived" ? archived : active });
        });
        await p.route("**/api/projects/proj-archive/archive", (route) => {
          const body = route.request().postDataJSON();
          decisions.push(body.archived);
          if (body.archived) {
            archived = active;
            active = [];
          } else {
            active = archived;
            archived = [];
          }
          return json(route, { ok: true });
        });
        await p.route("**/api/projects/templates", (route) => json(route, { templates: [] }));
      },
    });
    try {
      await openNav(page, "Projets");
      await page.getByText("Projet Réversible", { exact: true }).waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "Archiver le projet Projet Réversible" }).click();
      const confirm = page.getByRole("dialog", { name: "Confirmer l'archivage" });
      await confirm.getByRole("button", { name: "Archiver", exact: true }).click();
      await page.getByText("Aucun projet actif.", { exact: false }).waitFor({ timeout: 15_000 });

      await page.getByRole("button", { name: /Projets archivés \(1\)/u }).click();
      const archives = page.getByRole("region", { name: "Projets archivés" });
      await archives.getByText("Projet Réversible", { exact: true }).waitFor({ timeout: 15_000 });
      await archives.getByRole("button", { name: "Restaurer", exact: true }).click();
      await page.getByText("Projet Réversible", { exact: true }).waitFor({ timeout: 15_000 });
      assert.deepEqual(decisions, [true, false]);
    } finally {
      await ctx.close();
    }
  });
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

function buildRecord(overrides = {}) {
  return { id: "build-a", project_id: "proj-1", status: "running", created_at: "2026-09-10T00:00:00.000Z",
    stdout: "", stderr: "", error: null, truncated: 0, artifact_bytes: 1024, ...overrides };
}

async function mockNativeProject(page) {
  const p = project({ status: "completed", template_id: "web-vitrine", repo_path: "/tmp/native-site" });
  await mockShell(page, { projects: [p] });
  await page.route("**/api/projects/templates", (route) => json(route, { templates: [] }));
  await page.route("**/api/projects/lifecycle/proj-1", (route) => json(route, { ok: true, project: p }));
  await page.route("**/api/projects/proj-1/patches", (route) => json(route, { patches: [] }));
}

async function openBuildPanel(page) {
  await openNav(page, "Projets");
  await page.getByRole("button", { name: "Voir détails", exact: true }).first().click();
  const panel = page.getByRole("region", { name: "Construction du site" });
  await panel.waitFor(); return panel;
}

describe("lot B — construction native : récupération et conservation visibles", () => {
  it("explique les refus sans message serveur et conserve le journal d'erreur", async () => {
    let reads = 0; let artifactReads = 0; let current = null; let starts = 0; let stops = 0; let deletions = 0;
    let saved = [buildRecord({ id: "saved", status: "succeeded" })];
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockNativeProject(p);
      await p.route("**/api/projects/proj-1/builds/latest", (r) => ++reads === 1
        ? json(r, { ok: false }, 503) : json(r, { ok: true, build: current }));
      await p.route("**/api/projects/proj-1/builds/artifacts", (r) => ++artifactReads === 2
        ? json(r, { ok: false }, 503) : json(r, { ok: true, artifacts: saved }));
      await p.route("**/api/projects/proj-1/builds", (r) => {
        if (++starts === 1) return json(r, { ok: false }, 409);
        current = buildRecord({ stderr: "Erreur du compilateur <script>window.stderrExecuted=true</script>" });
        return json(r, { ok: true, build: current }, 202);
      });
      await p.route("**/api/projects/proj-1/builds/build-a/stop", (r) => {
        if (++stops === 1) return json(r, { ok: false }, 503);
        current = { ...current, status: "failed" }; return json(r, { ok: true, build: current });
      });
      await p.route("**/api/projects/proj-1/builds/saved/artifact", (r) => {
        if (++deletions === 1) return json(r, { ok: false }, 503);
        saved = []; return json(r, { ok: true });
      });
    } });
    try {
      const panel = await openBuildPanel(page);
      await panel.getByText(/État de construction indisponible/).waitFor();
      await panel.getByText(/Résultats conservés indisponibles/).waitFor();
      await panel.getByRole("alert").waitFor({ state: "detached" });
      await panel.getByRole("button", { name: "Construire", exact: true }).click();
      await panel.getByText("Construction refusée.", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Construire", exact: true }).click();
      await panel.getByText("Construction en cours", { exact: true }).waitFor();
      assert.match(await panel.getByLabel("Sortie de construction").innerText(), /Erreur du compilateur <script>/);
      assert.equal(await page.evaluate(() => window.stderrExecuted), undefined);
      await panel.getByRole("button", { name: "Arrêter", exact: true }).click();
      await panel.getByText("Arrêt non confirmé.", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Arrêter", exact: true }).click();
      await panel.getByText("Construction échouée", { exact: true }).waitFor();
      await panel.getByRole("button", { name: "Supprimer cet export", exact: true }).click();
      await panel.getByText("Suppression refusée.", { exact: true }).waitFor();
      assert.equal(await panel.getByRole("link", { name: /ZIP/ }).count(), 1);
      await panel.getByRole("button", { name: "Supprimer cet export", exact: true }).click();
      await panel.getByRole("link", { name: /ZIP/ }).waitFor({ state: "detached" });
      assert.deepEqual([starts, stops, deletions], [2, 2, 2]);
    } finally { await ctx.close(); }
  });

  it("ignore une ancienne lecture en cours après confirmation de fin", async () => {
    let reads = 0; let current = buildRecord(); let staleRoute;
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockNativeProject(p);
      await p.route("**/api/projects/proj-1/builds/artifacts", (r) => json(r, { ok: true, artifacts: [] }));
      await p.route("**/api/projects/proj-1/builds/latest", (r) => {
        reads++;
        if (reads === 2) { staleRoute = r; return; }
        return json(r, { ok: true, build: reads >= 3 ? { ...current, stdout: "Lecture récente du serveur" } : current });
      });
      await p.route("**/api/projects/proj-1/builds/build-a/stop", (r) => {
        current = { ...current, status: "succeeded" }; return json(r, { ok: true, build: current });
      });
    } });
    try {
      const panel = await openBuildPanel(page);
      await panel.getByText("Construction en cours", { exact: true }).waitFor();
      const limit = Date.now() + 10000;
      while (!staleRoute && Date.now() < limit) await page.waitForTimeout(20);
      assert.ok(staleRoute, "une lecture précédente doit être retenue");
      await panel.getByRole("button", { name: "Arrêter", exact: true }).click();
      await panel.getByText("Construction réussie", { exact: true }).waitFor();
      // Le POST ne contient pas ce témoin. La troisième lecture doit donc
      // avoir été appliquée avant de libérer l'ancienne réponse en cours.
      await panel.getByLabel("Sortie de construction").filter({ hasText: "Lecture récente du serveur" }).waitFor({ state: "attached" });
      const staleResponse = page.waitForResponse((r) => r.url().endsWith("/builds/latest"));
      await json(staleRoute, { ok: true, build: buildRecord() }); await staleResponse;
      await page.waitForTimeout(2500);
      assert.equal(await panel.getByText("Construction réussie", { exact: true }).count(), 1);
      assert.equal(await panel.getByRole("button", { name: "Arrêter", exact: true }).count(), 0);
      assert.equal(reads, 3);
    } finally { await ctx.close(); }
  });

  it("conserve une demande après refus et rupture réseau, puis renouvelle sa clé après acceptation", async () => {
    let current = null;
    const keys = [];
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockNativeProject(p);
      await p.route("**/api/projects/proj-1/builds/artifacts", (r) => json(r, { ok: true, artifacts: [] }));
      await p.route("**/api/projects/proj-1/builds/latest", (r) => json(r, { ok: true, build: current }));
      await p.route("**/api/projects/proj-1/builds", (r) => {
        keys.push(r.request().postDataJSON().requestKey);
        if (keys.length === 1) return json(r, { ok: false, error: "Espace de construction indisponible" }, 409);
        if (keys.length === 2) return r.abort("failed");
        current = buildRecord({ id: `accepted-${keys.length}`, status: "running" });
        return json(r, { ok: true, build: current }, 202);
      });
    } });
    try {
      const panel = await openBuildPanel(page);
      const start = panel.getByRole("button", { name: "Construire", exact: true });
      await panel.locator("button:enabled").filter({ hasText: /^Construire$/ }).waitFor();
      await start.click(); await panel.getByText("Espace de construction indisponible", { exact: true }).waitFor();
      assert.equal(await start.isEnabled(), true);
      assert.equal(await panel.getByText("Construction réussie", { exact: true }).count(), 0);
      await start.click(); await panel.getByText(/Connexion interrompue. Réessayez/).waitFor();
      await start.click(); await panel.getByRole("button", { name: "Arrêter", exact: true }).waitFor();
      assert.equal(keys.length, 3); assert.equal(new Set(keys).size, 1);
      assert.equal(await panel.getByRole("alert").count(), 0);
      current = { ...current, status: "succeeded" };
      await panel.getByText("Construction réussie", { exact: true }).waitFor();
      await start.click(); await panel.getByRole("button", { name: "Arrêter", exact: true }).waitFor();
      assert.equal(keys.length, 4); assert.notEqual(keys[3], keys[0]);
    } finally { await ctx.close(); }
  });

  it("garde les exports pendant un refus de lecture et une rupture réseau, puis récupère sans construire", async () => {
    let state = "ready"; let posts = 0;
    const seen = new Set();
    const saved = buildRecord({ id: "saved-build", status: "succeeded" });
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockNativeProject(p);
      await p.route("**/api/projects/proj-1/builds/latest", (r) => json(r, { ok: true, build: buildRecord() }));
      await p.route("**/api/projects/proj-1/builds/artifacts", (r) => {
        seen.add(state);
        if (state === "refused") return json(r, { ok: false, error: "Lecture des exports refusée" }, 503);
        if (state === "disconnected") return r.abort("failed");
        return json(r, { ok: true, artifacts: [saved] });
      });
      p.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/builds")) posts++; });
    } });
    try {
      const panel = await openBuildPanel(page);
      const download = panel.locator('a[href$="/builds/saved-build/download"]');
      await download.waitFor();
      state = "refused"; await panel.getByText(/Lecture des exports refusée/).waitFor();
      assert.equal(await download.count(), 1);
      state = "disconnected"; await panel.getByRole("alert").filter({ hasText: /TypeError/ }).waitFor();
      assert.equal(await download.count(), 1);
      state = "recovered"; await panel.getByRole("alert").waitFor({ state: "detached" });
      assert.equal(await download.count(), 1); assert.equal(posts, 0);
      assert.deepEqual([...seen], ["ready", "refused", "disconnected", "recovered"]);
    } finally { await ctx.close(); }
  });

  it("ouvre le projet créé en échec natif et interdit une construction avant préparation", async () => {
    let created = false;
    const failed = project({ id: "native-failed", name: "Site préservé", template_id: "web-vitrine", status: "failed", last_workflow_id: null, repo_path: "/tmp/native-preserved" });
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockShell(p, { projects: [] });
      await p.route(/\/api\/projects(?:\?.*)?$/, (r) => json(r, { projects: created ? [failed] : [] }));
      await p.route("**/api/projects/templates", (r) => json(r, { templates: [{ ...TEMPLATES[0], id: "web-vitrine", ask_for: [] }] }));
      await p.route("**/api/projects/launch", (r) => { created = true; return json(r, { ok: true, project: failed }); });
      await p.route("**/api/projects/lifecycle/native-failed", (r) => json(r, { ok: true, project: failed }));
      await p.route("**/api/projects/native-failed/patches", (r) => json(r, { patches: [] }));
      await p.route("**/api/projects/native-failed/builds/latest", (r) => json(r, { ok: true, build: null }));
      await p.route("**/api/projects/native-failed/builds/artifacts", (r) => json(r, { ok: true, artifacts: [] }));
    } });
    try {
      await openNav(page, "Projets");
      await page.getByRole("button", { name: "Lancer un projet", exact: true }).click();
      const launch = page.getByRole("dialog", { name: "Lancer un nouveau projet" });
      await launch.getByRole("button", { name: /Site vitrine/ }).click();
      await launch.getByLabel("Nom du projet", { exact: false }).fill(failed.name);
      await launch.getByRole("button", { name: "Confirmer le lancement", exact: true }).click();
      const detail = page.getByRole("dialog", { name: "Détails du projet" });
      await detail.getByText(failed.name, { exact: true }).waitFor();
      const panel = detail.getByRole("region", { name: "Construction du site" });
      await panel.getByText("La préparation des fichiers doit se terminer avant la construction.", { exact: true }).waitFor();
      assert.equal(await panel.getByRole("button", { name: "Construire", exact: true }).isDisabled(), true);
      await detail.getByRole("button", { name: "Fermer", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: "Reprendre", exact: true }).count(), 0);
      assert.equal(created, true);
    } finally { await ctx.close(); }
  });

  it("conserve la reprise du workflow historique d'un ancien site et affiche son refus", async () => {
    let requests = 0;
    const legacy = project({ id: "legacy-site", template_id: "web-vitrine", status: "failed", last_workflow_id: "workflow-historique" });
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockShell(p, { projects: [legacy] });
      await p.route("**/api/projects/templates", (r) => json(r, { templates: [] }));
      await p.route("**/api/projects/lifecycle/legacy-site/resume", (r) => {
        assert.equal(r.request().method(), "POST"); requests++;
        return json(r, { ok: false, error: "Reprise du workflow historique refusée" }, 409);
      });
    } });
    try {
      await openNav(page, "Projets");
      await page.getByRole("button", { name: "Reprendre", exact: true }).click();
      await page.getByText("Reprise du workflow historique refusée", { exact: true }).waitFor();
      assert.equal(requests, 1);
    } finally { await ctx.close(); }
  });

  it("récupère une lecture HTTP refusée et retrouve une demande après réponse perdue", async () => {
    let reads = 0; let current = null; const keys = [];
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockNativeProject(p);
      await p.route("**/api/projects/proj-1/builds/artifacts", (r) => json(r, { ok: true, artifacts: [] }));
      await p.route("**/api/projects/proj-1/builds/latest", (r) => ++reads === 1
        ? json(r, { ok: false, error: "Lecture temporairement indisponible" }, 503)
        : json(r, { ok: true, build: current }));
      await p.route("**/api/projects/proj-1/builds", (r) => {
        keys.push(r.request().postDataJSON().requestKey);
        if (keys.length === 1) return r.abort("failed");
        current = buildRecord({ status: "failed", error: "Échec conservé" });
        return json(r, { ok: true, build: current }, 202);
      });
    } });
    try {
      const panel = await openBuildPanel(page);
      await panel.getByText(/Lecture temporairement indisponible/).waitFor();
      assert.equal(await panel.getByRole("button", { name: "Construire", exact: true }).isDisabled(), true);
      const start = panel.locator("button:enabled").filter({ hasText: /^Construire$/ });
      await start.waitFor({ timeout: 10000 });
      assert.equal(await panel.getByRole("alert").count(), 0); assert.ok(reads >= 2);
      await start.click(); await panel.getByText(/Connexion interrompue. Réessayez/).waitFor();
      await start.click(); await panel.getByText("Construction échouée", { exact: true }).waitFor();
      assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]);
      await page.reload({ waitUntil: "networkidle" }); await openBuildPanel(page);
      await page.getByText("Échec conservé", { exact: true }).waitFor(); assert.equal(keys.length, 2);
    } finally { await ctx.close(); }
  });

  it("retrouve l'aperçu et le ZIP si une réponse perdue revient après la réussite", async () => {
    let current = null; let artifactReads = 0; const keys = [];
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockNativeProject(p);
      await p.route("**/api/projects/proj-1/builds/latest", (r) => json(r, { ok: true, build: current }));
      await p.route("**/api/projects/proj-1/builds/artifacts", (r) => {
        artifactReads++;
        return json(r, { ok: true, artifacts: current ? [current] : [] });
      });
      await p.route("**/api/projects/proj-1/builds", (r) => {
        keys.push(r.request().postDataJSON().requestKey);
        current = buildRecord({ id: "completed-before-retry", status: "succeeded" });
        if (keys.length === 1) return r.abort("failed");
        return json(r, { ok: true, build: current }, 202);
      });
      await p.route("**/api/projects/proj-1/builds/completed-before-retry/preview/index.html",
        (r) => r.fulfill({ contentType: "text/html", body: "<h1>Résultat retrouvé</h1>" }));
    } });
    try {
      const panel = await openBuildPanel(page);
      const start = panel.locator("button:enabled").filter({ hasText: /^Construire$/ });
      await start.waitFor(); assert.equal(artifactReads, 1);
      await start.click(); await panel.getByText(/Connexion interrompue. Réessayez/).waitFor();
      await start.click(); await panel.getByText("Construction réussie", { exact: true }).waitFor();
      await panel.locator('a[href$="/builds/completed-before-retry/download"]').waitFor({ timeout: 5000 });
      await panel.getByRole("button", { name: "Voir l’aperçu", exact: true }).click();
      await panel.frameLocator('iframe[title="Aperçu statique du site"]').getByText("Résultat retrouvé", { exact: true }).waitFor();
      assert.equal(keys.length, 2); assert.equal(keys[0], keys[1]); assert.ok(artifactReads >= 2);
    } finally { await ctx.close(); }
  });

  it("affiche le journal et attend la confirmation d'extinction après Arrêter", async () => {
    let current = buildRecord({ stdout: "Création du site ébauché\n<script>window.pwned=true</script>", truncated: 1 });
    let stops = 0;
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockNativeProject(p);
      await p.route("**/api/projects/proj-1/builds/artifacts", (r) => json(r, { ok: true, artifacts: [] }));
      await p.route("**/api/projects/proj-1/builds/latest", (r) => json(r, { ok: true, build: current }));
      await p.route("**/api/projects/proj-1/builds/build-a/stop", (r) => {
        stops++;
        if (stops === 1) return json(r, { ok: false, error: "Arrêt temporairement refusé" }, 503);
        if (stops === 2) return r.abort("failed");
        current = { ...current, status: "stopping" }; return json(r, { ok: true, build: current });
      });
    } });
    try {
      const panel = await openBuildPanel(page);
      await panel.getByText("Construction en cours", { exact: true }).waitFor();
      assert.match(await panel.getByLabel("Sortie de construction").innerText(), /Création du site ébauché/);
      assert.equal(await page.evaluate(() => window.pwned), undefined);
      await panel.getByRole("button", { name: "Arrêter", exact: true }).click();
      await panel.getByText("Arrêt temporairement refusé", { exact: true }).waitFor();
      assert.equal(await panel.getByText("Construction en cours", { exact: true }).count(), 1);
      await panel.getByRole("button", { name: "Arrêter", exact: true }).click();
      await panel.getByRole("alert").filter({ hasText: /TypeError|fetch/i }).waitFor();
      assert.equal(await panel.getByRole("button", { name: "Arrêter", exact: true }).isEnabled(), true);
      await panel.getByRole("button", { name: "Arrêter", exact: true }).click();
      await panel.getByText("Arrêt demandé — vérification en cours", { exact: true }).waitFor();
      assert.equal(await panel.getByRole("button", { name: "Arrêter", exact: true }).isDisabled(), true);
      assert.equal(await panel.getByText("Construction arrêtée", { exact: true }).count(), 0);
      current = { ...current, status: "cancelled" };
      await panel.getByText("Construction arrêtée", { exact: true }).waitFor({ timeout: 10000 });
      assert.equal(stops, 3); assert.equal(await panel.getByRole("button", { name: "Construire", exact: true }).isEnabled(), true);
      assert.equal(await panel.getByRole("link", { name: /ZIP/ }).count(), 0);
    } finally { await ctx.close(); }
  });

  it("garde l'export réussi après un nouvel échec et permet sa suppression explicite", async () => {
    let saved = [buildRecord({ status: "succeeded" })]; let deletions = 0;
    const { ctx, page } = await harness.newPage({ beforeGoto: async (p) => {
      await mockNativeProject(p);
      await p.route("**/api/projects/proj-1/builds/latest", (r) => json(r, { ok: true, build: buildRecord({ id: "build-b", status: "failed", error: "La nouvelle construction a échoué" }) }));
      await p.route("**/api/projects/proj-1/builds/artifacts", (r) => json(r, { ok: true, artifacts: saved }));
      await p.route("**/api/projects/proj-1/builds/build-a/preview/index.html", (r) => r.fulfill({ contentType: "text/html", body: "<h1>Version conservée</h1>" }));
      await p.route("**/api/projects/proj-1/builds/build-a/artifact", (r) => {
        assert.equal(r.request().method(), "DELETE"); deletions++;
        if (deletions === 1) return json(r, { ok: false, error: "Suppression temporairement refusée" }, 503);
        if (deletions === 2) return r.abort("failed");
        saved = []; return json(r, { ok: true });
      });
    } });
    try {
      const panel = await openBuildPanel(page);
      await panel.getByText("Construction échouée", { exact: true }).waitFor();
      const download = panel.getByRole("link", { name: "Télécharger le site construit (ZIP)", exact: true });
      assert.match(await download.getAttribute("href"), /build-a\/download$/);
      await panel.getByRole("button", { name: "Voir l’aperçu", exact: true }).click();
      const preview = panel.locator("iframe");
      assert.equal(await preview.getAttribute("sandbox"), "allow-same-origin");
      await page.frameLocator('iframe[title="Aperçu statique du site"]').getByText("Version conservée").waitFor();
      await panel.getByRole("button", { name: "Masquer l’aperçu", exact: true }).click();
      assert.equal(await preview.count(), 0);
      await panel.getByRole("button", { name: "Voir l’aperçu", exact: true }).click();
      await panel.getByRole("button", { name: "Supprimer cet export", exact: true }).click();
      await panel.getByText("Suppression temporairement refusée", { exact: true }).waitFor();
      assert.equal(await download.isVisible(), true); assert.equal(await preview.count(), 1);
      await panel.getByRole("button", { name: "Supprimer cet export", exact: true }).click();
      await panel.getByRole("alert").filter({ hasText: /TypeError|fetch/i }).waitFor();
      assert.equal(await download.isVisible(), true); assert.equal(await preview.count(), 1);
      await panel.getByRole("button", { name: "Supprimer cet export", exact: true }).click();
      await download.waitFor({ state: "hidden" }); assert.equal(await preview.count(), 0); assert.equal(deletions, 3);
      await panel.getByText("Construction échouée", { exact: true }).waitFor();
    } finally { await ctx.close(); }
  });
});

const CONV = {
  id: "conv-a",
  title: "ConvAlpha",
  mode: "direct",
  context_path: null,
  project_id: "proj-1",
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
    color: "#5b8def",
    created_at: "2026-08-15T12:00:00.000Z",
    updated_at: "2026-08-15T12:00:00.000Z",
    ...overrides,
  };
}

async function mockShell(p, { projects = [project()] } = {}) {
  await p.route(/\/api\/projects(?:\?.*)?$/, (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const scope = new URL(route.request().url()).searchParams.get("scope");
    return json(route, { projects: scope === "archived" ? [] : projects });
  });
  await p.route("**/api/conversations**", (route) => {
    const url = route.request().url();
    if (route.request().method() !== "GET") return route.continue();
    if (/\/api\/conversations\/?(\?|$)/.test(url)) return json(route, { conversations: [CONV] });
    if (url.includes("/api/conversations/conv-a")) return json(route, { conversation: CONV, messages: [] });
    return route.continue();
  });
}

async function openNav(page, name) {
  await goTo(page, name);
  await page.waitForTimeout(400);
}

/** Retire l'attribut `disabled` du DOM puis tente un vrai clic. React refuse
 *  d'appeler `onClick` tant que ses PROPS portent `disabled` : cet appel
 *  vérifie que retirer l'attribut côté DOM ne suffit pas à déclencher
 *  l'action. Renvoie ensuite la page à son état de rendu. */
async function clickPastDisabled(locator) {
  await locator.evaluate((element) => element.removeAttribute("disabled"));
  await locator.click();
}

const TEMPLATES = [
  {
    id: "tpl-ok",
    name: "Site vitrine",
    description: "Génère un site statique.",
    category: "web",
    available: true,
    unavailable_tools: [],
    ask_for: [
      { name: "cible", label: "Public cible", type: "select", required: true, options: ["b2b", "b2c"] },
      { name: "brief", label: "Brief détaillé", type: "textarea", required: true },
      { name: "domaine", label: "Nom de domaine", type: "text", required: false },
    ],
  },
  {
    id: "tpl-ko",
    name: "Déploiement Fly",
    description: "Déploie sur Fly.io.",
    category: "ops",
    available: false,
    unavailable_tools: ["fly.deploy", "gh.push"],
    ask_for: [],
  },
];

describe("lot8 — tableau de bord projets : modèles et formulaire de lancement", () => {
  it("distingue un modèle indisponible d'un modèle utilisable et construit le bon formulaire", async () => {
    const launchBodies = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p, {
          projects: [
            project(),
            project({ id: "proj-4", name: "Projet Delta", status: "cancelled", path: "/tmp/d" }),
          ],
        });
        await p.route("**/api/projects/templates", (route) => json(route, { templates: TEMPLATES }));
        await p.route("**/api/projects/launch", (route) => {
          launchBodies.push(route.request().postDataJSON());
          return json(route, { ok: false, error: "quota de lancement atteint" });
        });
      },
    });
    try {
      await openNav(page, "Projets");
      await page.getByText("2 projets affichés").waitFor({ timeout: 30_000 });

      // Statut « cancelled » : icône + libellé français dédiés (STATUS_LABELS).
      assert.equal(await page.getByText("Annulé par le juge", { exact: true }).count(), 1);

      await page.getByRole("button", { name: "Lancer un projet", exact: true }).click();
      const modal = page.getByRole("dialog", { name: "Lancer un nouveau projet" });
      await modal.waitFor({ timeout: 10_000 });

      // Modèle indisponible : bouton désactivé, badge « À connecter », liste
      // des outils manquants, et aria-describedby qui pointe ce paragraphe.
      const ko = modal.getByRole("button", { name: /Déploiement Fly/ });
      assert.equal(await ko.isDisabled(), true);
      assert.equal(await modal.getByText("À connecter", { exact: true }).count(), 1);
      assert.equal(
        await modal.getByText("Outils indisponibles : fly.deploy, gh.push", { exact: false }).count(),
        1,
      );
      assert.equal(await ko.getAttribute("aria-describedby"), "template-unavailable-tpl-ko");
      // Le modèle utilisable, lui, ne décrit rien de tel.
      const ok = modal.getByRole("button", { name: /Site vitrine/ });
      assert.equal(await ok.getAttribute("aria-describedby"), null);

      // Retirer l'attribut `disabled` du DOM ne suffit pas : React garde la
      // sélection bloquée tant que ses props portent `disabled`. Aucun
      // formulaire de lancement n'apparaît.
      await clickPastDisabled(ko);
      await page.waitForTimeout(300);
      assert.equal(await modal.getByRole("button", { name: /Site vitrine/ }).count(), 1);
      assert.equal(await modal.locator("#project-launch-project-name").count(), 0);

      // Modèle utilisable : le formulaire construit un contrôle par type de
      // champ déclaré (select / textarea / input) avec les bons `htmlFor`.
      await ok.click();
      await modal.getByLabel("Nom du projet", { exact: false }).waitFor({ timeout: 10_000 });
      assert.equal(await modal.locator("select#project-launch-cible").count(), 1);
      assert.equal(await modal.locator("textarea#project-launch-brief").count(), 1);
      assert.equal(await modal.locator("input#project-launch-domaine").count(), 1);
      assert.equal(
        await modal.locator('label[for="project-launch-cible"]').textContent(),
        "Public cible *",
      );

      await modal.locator("#project-launch-project-name").fill("Alpha bis");
      await modal.locator("select#project-launch-cible").selectOption("b2b");
      await modal.locator("textarea#project-launch-brief").fill("un brief");
      await modal.locator("input#project-launch-domaine").fill("exemple.fr");
      await modal.getByRole("button", { name: "Confirmer le lancement" }).click();

      // Le refus serveur est affiché mot pour mot, et le corps envoyé porte
      // bien les trois champs saisis.
      await modal.getByText("quota de lancement atteint", { exact: false }).waitFor({ timeout: 15_000 });
      assert.equal(launchBodies.length, 1);
      assert.deepEqual(launchBodies[0], {
        template_id: "tpl-ok",
        name: "Alpha bis",
        inputs: { cible: "b2b", brief: "un brief", domaine: "exemple.fr" },
      });

      // La croix ferme la modale ET oublie le modèle sélectionné.
      await modal.getByRole("button", { name: "Fermer", exact: true }).click();
      await modal.waitFor({ state: "hidden", timeout: 10_000 });
      await page.getByRole("button", { name: "Lancer un projet", exact: true }).click();
      await modal.getByRole("button", { name: /Site vitrine/ }).waitFor({ timeout: 10_000 });
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — bandeau d'approbation de workflow", () => {
  it("annonce un point de contrôle humain, nomme l'étape à juger et propage l'approbation", async () => {
    let workflowStatus = "paused";
    let lifecycleReads = 0;
    let projectName = "Projet Alpha";
    const approvals = [];
    let reviewAvailable = false;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/projects/templates", (route) => json(route, { templates: [] }));
        await p.route("**/api/projects/lifecycle/proj-1", (route) => { lifecycleReads++; return json(route, {
          ok: true,
          project: project({ name: projectName }),
          last_workflow: { id: "wf-1", title: "Déployer la vitrine", status: workflowStatus, goal: "livrer" },
        }); });
        await p.route("**/api/workflows/wf-1/steps", (route) => json(route, {
          ok: true,
          steps: [{ id: "s0", step_index: 0, tool_id: "fs.write", status: "done", error: null }],
        }));
        await p.route("**/api/workflows/wf-1", (route) => json(route, {
          ok: true,
          workflow: {
            id: "wf-1",
            title: "Déployer la vitrine",
            goal: "livrer",
            status: workflowStatus,
            current_step: 1,
            confirm_id: "cfm-42",
            payload_sha256: "abcdef0123456789",
            expires_at: null,
            error: null,
            finished_at: null,
          },
          steps: [
            { step_index: 0, tool_id: "fs.read", args: {}, depends_on: [], status: "done", result: null, error: null },
            { step_index: 1, tool_id: "notes.add", args: { _requires_confirm: true }, depends_on: [0], status: "pending", result: null, error: null },
          ],
        }));
        await p.route("**/api/tools/pending", (route) => json(route, { ok: true, pending: reviewAvailable ? [{
          id: "cfm-42", tool_id: "notes.add", args_json: JSON.stringify({ note: "Carnet bleu" }), action_sha256: "d".repeat(64),
        }] : [] }));
        await p.route("**/api/workflows/wf-1/approve", (route) => {
          approvals.push(route.request().postDataJSON());
          workflowStatus = "running";
          return json(route, { ok: true });
        });
      },
    });
    try {
      await openNav(page, "Projets");
      await page.getByRole("button", { name: "Voir détails" }).first().click();
      const detail = page.getByRole("dialog", { name: "Détails du projet" });
      await detail.waitFor({ timeout: 20_000 });

      // Workflow en pause AVEC confirm_id : ce n'est pas « en cours », c'est
      // une validation humaine, et l'étape exacte à juger est nommée.
      await detail.getByText("Validation humaine requise", { exact: true }).waitFor({ timeout: 15_000 });
      const checkpoint = detail.locator(".wf-banner__checkpoint");
      assert.match(await checkpoint.textContent(), /Action à juger/);
      assert.match(await checkpoint.textContent(), /étape 2/);
      assert.match(await checkpoint.textContent(), /notes\.add/);
      // Une étape marquée `_requires_confirm` déclenche l'avertissement.
      assert.equal(await detail.locator(".wf-banner__warn").count(), 1);

      // Approuver : le corps envoyé porte le confirm_id lu sur le workflow,
      // et le parent est notifié (le détail se rafraîchit).
      const approve = detail.getByRole("button", { name: "Approuver" });
      await detail.getByText(/Les détails signés de cette étape sont indisponibles/u).waitFor();
      assert.equal(await approve.isDisabled(), true);
      assert.equal(approvals.length, 0);
      reviewAvailable = true;
      await detail.getByText(/Carnet bleu/u).waitFor();
      await approve.click();
      await page.waitForTimeout(1500);
      assert.equal(approvals.length, 1);
      assert.equal(approvals[0].decision, "approved");
      assert.equal(approvals[0].confirm_id, "cfm-42");
      assert.equal(approvals[0].strict, true);
      assert.equal(approvals[0].action_sha256, "d".repeat(64));
      await detail.getByText("Action en cours", { exact: true }).waitFor({ timeout: 15_000 });
      const beforePoll = lifecycleReads;
      projectName = "Projet actualisé après approbation";
      await detail.getByRole("heading", { name: projectName, exact: true }).waitFor({ timeout: 10000 });
      assert.ok(lifecycleReads > beforePoll);
      await detail.getByRole("button", { name: "Fermer", exact: true }).click();
      const afterClose = lifecycleReads;
      await page.waitForTimeout(2500);
      assert.equal(lifecycleReads, afterClose, "le détail fermé ne doit plus relire son workflow");
    } finally {
      await ctx.close();
    }
  });

  it("réclame la validation humaine même quand l'étape courante est introuvable, sans inventer d'action", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/projects/templates", (route) => json(route, { templates: [] }));
        await p.route("**/api/projects/lifecycle/proj-1", (route) => json(route, {
          ok: true,
          project: project(),
          last_workflow: { id: "wf-2", title: "Workflow désynchronisé", status: "paused", goal: "livrer" },
        }));
        await p.route("**/api/workflows/wf-2/steps", (route) => json(route, { ok: true, steps: [] }));
        await p.route("**/api/workflows/wf-2", (route) => json(route, {
          ok: true,
          workflow: {
            id: "wf-2", title: "Workflow désynchronisé", goal: "livrer", status: "paused",
            // Aucune étape ne porte cet index : le bandeau ne doit RIEN nommer.
            current_step: 7,
            confirm_id: "cfm-77", payload_sha256: null, expires_at: null,
            error: null, finished_at: null,
          },
          steps: [
            { step_index: 0, tool_id: "fs.read", args: {}, depends_on: [], status: "done", result: null, error: null },
          ],
        }));
      },
    });
    try {
      await openNav(page, "Projets");
      await page.getByRole("button", { name: "Voir détails" }).first().click();
      const detail = page.getByRole("dialog", { name: "Détails du projet" });
      await detail.getByText("Validation humaine requise", { exact: true }).waitFor({ timeout: 25_000 });
      // Pas d'étape correspondante → aucun encart « Action à juger » inventé,
      // le refus reste disponible et l’approbation attend les détails.
      assert.equal(await detail.locator(".wf-banner__checkpoint").count(), 0);
      assert.ok(await detail.getByRole("button", { name: "Approuver" }).isDisabled());
      assert.ok(await detail.getByRole("button", { name: "Refuser" }).isEnabled());
      // payload_sha256 nul → hash vide, jamais un faux identifiant.
      assert.equal(await detail.locator(".wf-banner__hash").textContent(), "#");
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — page Mémoire", () => {
  it("cherche à la touche Entrée, énonce le vide avec la requête et déplie un extrait", async () => {
    let searchCalls = 0;
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/memory/v2/search**", (route) => {
          searchCalls += 1;
          return json(route, {
            results: searchCalls === 1 ? [] : [{
              id: "chunk-7", source: "conversation", source_path: "conv/a", title: "Note gamma",
              content_preview: "extrait gamma", priority_boost: 0,
              source_ts: "2026-08-15T12:00:00.000Z", indexed_at: "2026-08-15T12:00:00.000Z",
              score: 0.9, bm25: 0.5, recency: 0.4,
            }],
          });
        });
        await p.route("**/api/memory/v2/chunk/**", (route) =>
          json(route, { content: "contenu complet du chunk sept" }));
      },
    });
    try {
      await expert(page);
      await openNav(page, "Mémoire");
      const field = page.getByLabel("Rechercher dans la mémoire");
      await field.waitFor({ timeout: 30_000 });

      // Entrée déclenche la recherche (pas seulement le bouton).
      await field.fill("gamma");
      await field.press("Enter");
      await page.getByText("Aucun résultat pour « gamma ». Essaie un autre terme ou une autre source.", { exact: true })
        .waitFor({ timeout: 15_000 });
      assert.equal(searchCalls, 1);

      // Entrée sur une requête vide n'appelle rien.
      await field.fill("   ");
      await field.press("Enter");
      await page.waitForTimeout(400);
      assert.equal(searchCalls, 1);

      await field.fill("gamma");
      await field.press("Enter");
      await page.getByText("Note gamma", { exact: true }).waitFor({ timeout: 15_000 });
      assert.equal(searchCalls, 2);

      // Cliquer un résultat charge et déplie son contenu intégral ; recliquer
      // le replie.
      await page.getByText("Note gamma", { exact: true }).click();
      await page.getByText("contenu complet du chunk sept", { exact: true }).waitFor({ timeout: 15_000 });
      await page.getByText("Note gamma", { exact: true }).click();
      await page.waitForTimeout(400);
      assert.equal(await page.getByText("contenu complet du chunk sept", { exact: true }).count(), 0);
    } finally {
      await ctx.close();
    }
  });
});

describe("lot8 — mémoire projet du Studio", () => {
  it("remplace une entrée après confirmation, garde le bouton bloqué tant que le brouillon est vide", async () => {
    const supersedes = [];
    let items = [
      {
        id: "mem-1", project_id: "proj-1", kind: "decision", title: "Choix du runtime",
        content: "Node 22 partout.", source_type: "manual", source_id: null, confidence: 1,
        status: "active", supersedes_id: null,
        created_at: "2026-08-15T12:00:00.000Z", updated_at: "2026-08-15T12:00:00.000Z",
      },
      {
        id: "mem-2", project_id: "proj-1", kind: "gotcha", title: "Piège CI",
        content: "Le cache npm ment.", source_type: "manual", source_id: null, confidence: 0.5,
        status: "draft", supersedes_id: null,
        created_at: "2026-08-15T12:00:00.000Z", updated_at: "2026-08-15T12:00:00.000Z",
      },
    ];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await p.addInitScript(() => localStorage.setItem("boby.currentProjectId", "proj-1"));
        await mockShell(p);
        await p.route("**/api/engine/runs**", (route) => json(route, { ok: true, runs: [] }));
        await p.route("**/api/editor/tree**", (route) => json(route, { ok: true, tree: [] }));
        await p.route("**/api/projects/proj-1/memory**", (route) => json(route, { items }));
        await p.route("**/api/memory/mem-1/supersede", (route) => {
          supersedes.push(route.request().postDataJSON());
          items = [{ ...items[0], id: "mem-3", title: "Choix du runtime v2", content: "Node 24 partout." }, items[1]];
          return json(route, { ok: true });
        });
      },
    });
    try {
      await openNav(page, "Studio");
      await page.locator("nav.dev-studio__tabs button").filter({ hasText: "Mémoire" }).click();
      const panel = page.locator('[data-testid="project-memory-panel"]');
      await panel.waitFor({ timeout: 30_000 });

      // Une entrée `draft` propose « Activer » ; une entrée `active` non.
      const draftItem = panel.locator('[data-testid="memory-item-mem-2"]');
      assert.equal(await draftItem.getByRole("button", { name: "Activer" }).count(), 1);
      assert.equal(
        await panel.locator('[data-testid="memory-item-mem-1"]').getByRole("button", { name: "Activer" }).count(),
        0,
      );

      const trigger = panel.locator('[data-testid="memory-item-mem-1"]').getByRole("button", { name: "Supersede" });
      await trigger.evaluate((element) => { element.dataset.probeTrigger = "1"; });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: "Remplacer cette mémoire" });
      await dialog.waitFor({ timeout: 10_000 });
      await page.waitForFunction(
        () => document.activeElement?.closest(".boby-dialog") !== null,
        null,
        { timeout: 5_000 },
      );
      // À la fermeture, le focus revient sur le bouton qui a ouvert le
      // dialogue : sans ça l'utilisateur au clavier repart de la racine du
      // document à chaque aller-retour.
      await dialog.getByRole("button", { name: "Annuler" }).click();
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      assert.equal(await trigger.count(), 1, "le déclencheur doit être resté monté");
      assert.equal(
        await page.evaluate(() => document.activeElement instanceof HTMLElement &&
          document.activeElement.dataset.probeTrigger === "1"),
        true,
        "le focus n'est pas revenu sur le bouton déclencheur",
      );

      await trigger.click();
      await dialog.waitFor({ timeout: 10_000 });

      const confirm = dialog.getByRole("button", { name: "Créer la nouvelle version" });
      const title = dialog.locator("input").first();
      const content = dialog.locator("textarea").first();
      // Le brouillon est pré-rempli avec la version courante.
      assert.equal(await title.inputValue(), "Choix du runtime");
      assert.equal(await content.inputValue(), "Node 22 partout.");

      // Contenu vidé → confirmation interdite. Titre blanc aussi.
      await content.fill("");
      assert.equal(await confirm.isDisabled(), true);
      await title.fill("   ");
      assert.equal(await confirm.isDisabled(), true);
      await title.fill("Choix du runtime");
      await content.fill("x");
      assert.equal(await confirm.isDisabled(), false);
      await content.fill("");
      assert.equal(await confirm.isDisabled(), true);
      // Retirer `disabled` du DOM n'ouvre aucune porte : React ne délivre pas
      // le clic, aucune requête ne part et le dialogue reste ouvert.
      await clickPastDisabled(confirm);
      await page.waitForTimeout(400);
      assert.equal(supersedes.length, 0);
      assert.equal(await dialog.count(), 1);

      // Une frappe qui arrive APRÈS la fermeture ne ressuscite pas le
      // brouillon : l'`updater` reçoit l'état déjà remis à null et le laisse
      // à null. Escape (écouteur natif, mise à jour différée par React) puis
      // saisie dans le même tour de boucle : les deux mises à jour sont
      // traitées dans l'ordre, la seconde voit `null`.
      const ghostKeystroke = async (selector, value) => page.evaluate(
        ({ selector, value }) => {
          const field = document.querySelector(`.boby-dialog ${selector}`);
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          const proto = Object.getPrototypeOf(field);
          Object.getOwnPropertyDescriptor(proto, "value").set.call(field, value);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        },
        { selector, value },
      );

      await ghostKeystroke("input", "titre fantôme");
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      assert.equal(supersedes.length, 0);
      assert.equal(await page.getByText("titre fantôme", { exact: true }).count(), 0);

      // Même course, côté contenu.
      await panel.locator('[data-testid="memory-item-mem-1"]').getByRole("button", { name: "Supersede" }).click();
      await dialog.waitFor({ timeout: 10_000 });
      await ghostKeystroke("textarea", "contenu fantôme");
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      assert.equal(supersedes.length, 0);
      assert.equal(await page.getByText("contenu fantôme", { exact: true }).count(), 0);

      // Reprise : brouillon complet → la requête part avec le kind d'origine.
      await panel.locator('[data-testid="memory-item-mem-1"]').getByRole("button", { name: "Supersede" }).click();
      await dialog.waitFor({ timeout: 10_000 });
      await dialog.locator("input").first().fill("Choix du runtime v2");
      await dialog.locator("textarea").first().fill("Node 24 partout.");
      await dialog.getByRole("button", { name: "Créer la nouvelle version" }).click();
      await dialog.waitFor({ state: "hidden", timeout: 15_000 });
      assert.equal(supersedes.length, 1);
      assert.deepEqual(supersedes[0], {
        newItem: {
          kind: "decision",
          title: "Choix du runtime v2",
          content: "Node 24 partout.",
          sourceType: "manual",
        },
      });
      await panel.getByText("Choix du runtime v2", { exact: true }).waitFor({ timeout: 15_000 });
    } finally {
      await ctx.close();
    }
  });

  it("l'onglet Missions se referme sur l'onglet Code", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        await mockShell(p);
        await p.route("**/api/engine/runs**", (route) => json(route, { ok: true, runs: [] }));
        await p.route("**/api/editor/tree**", (route) => json(route, { ok: true, tree: [] }));
      },
    });
    try {
      await openNav(page, "Studio");
      const surface = page.locator(".dev-studio__surface");
      await surface.waitFor({ timeout: 30_000 });
      await page.locator("nav.dev-studio__tabs button").filter({ hasText: "Missions" }).click();
      assert.equal(await surface.getAttribute("data-studio-tab"), "missions");
      await surface.getByRole("heading", { name: /Moteur — Missions/ }).waitFor({ timeout: 20_000 });
      // Le bouton « Fermer » de l'en-tête existe et n'est pas désactivé, mais
      // il est rendu sans surface cliquable dans le Studio (défaut CSS
      // signalé) : on déclenche donc son gestionnaire directement.
      const closeButton = surface.locator('button[aria-label="Fermer"]');
      assert.equal(await closeButton.count(), 1);
      assert.equal(await closeButton.isDisabled(), false);
      await closeButton.dispatchEvent("click");
      await page.waitForTimeout(400);
      assert.equal(await surface.getAttribute("data-studio-tab"), "code");
    } finally {
      await ctx.close();
    }
  });
});
