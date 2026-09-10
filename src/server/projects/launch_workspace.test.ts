// Lancement d'un projet : rebasage des chemins du template vers le repo isolé,
// route de lancement, et refus quand le workspace ne peut pas être provisionné.
//
// Tout est confiné dans des racines temporaires (`BOBY_PROJECTS_ROOT`,
// `BOBY_WORKSPACES_ROOT`) : aucune écriture hors du dossier du test.

import { describe, it, before, beforeEach } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";

const TMP = mkdtempSync(join(tmpdir(), "boby-projects-launch-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_WORKSPACES_ROOT = join(TMP, "workspaces");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });
mkdirSync(process.env.BOBY_WORKSPACES_ROOT, { recursive: true });

const reg = await import(
  "../mcp/gateway/tools_registry.ts"
);
const { _resetForTest: resetWorkflows } = await import(
  "../workflows/store.ts"
);
const { launchProject, rebaseProjectDag } = await import(
  "./lifecycle.ts"
);
const { registerProjectLifecycleRoutes } = await import(
  "./routes.ts"
);
const { projectDirFor } = await import(
  "./workspace.ts"
);
const TEMPLATE_TOOLS = [
  ["filesystem.create_directory", "filesystem"],
  ["filesystem.write_file", "filesystem"],
  ["git.commit", "git"],
  ["gh.create_pr", "gh"],
] as const;

before(() => {
  resetWorkflows();
});

beforeEach(() => {
  reg._resetForTest();
  for (const [tool_id, server_id] of TEMPLATE_TOOLS) {
    reg.upsertEntry({ tool_id, server_id, description: tool_id, install_status: "ready" });
  }
});

describe("rebaseProjectDag — chemins du template vers le repo isolé", () => {
  it("ne rebase QUE ce qui est sous la racine du template", () => {
    const dag = [
      { index: 0, tool_id: "filesystem.create_directory", args: { path: "site" }, depends_on: [], description: "root", requires_confirm: false },
      { index: 1, tool_id: "filesystem.write_file", args: { path: "site/index.html" }, depends_on: [0], description: "page", requires_confirm: false },
      // Chemin HORS racine du template : il ne doit pas être tronqué, sinon un
      // template écrirait à un emplacement différent de celui qu'il déclare.
      { index: 2, tool_id: "filesystem.write_file", args: { path: "ailleurs/note.txt" }, depends_on: [0], description: "hors racine", requires_confirm: false },
      // Piège : même préfixe mais AUTRE dossier (« site-bis » n'est pas « site »).
      { index: 3, tool_id: "filesystem.write_file", args: { path: "site-bis/x.txt" }, depends_on: [0], description: "faux préfixe", requires_confirm: false },
    ];
    const rebased = rebaseProjectDag(dag, "/tmp/repo-isole");
    assert.equal(rebased[0].args.path, ".");
    assert.equal(rebased[1].args.path, "index.html");
    assert.equal(rebased[2].args.path, "ailleurs/note.txt");
    assert.equal(rebased[3].args.path, "site-bis/x.txt");
  });
});

describe("POST /api/projects/launch", () => {
  it("crée le projet et son workflow depuis un template du catalogue", async () => {
    const app = Fastify({ logger: false });
    registerProjectLifecycleRoutes(app);
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/projects/launch",
        headers: { "x-boby-user": "bibi" },
        payload: { template_id: "web-vitrine", name: "Site Lancement", inputs: { description: "Présentation du site" } },
      });
      // 201 : la ressource projet est créée par cet appel.
      assert.equal(res.statusCode, 201);
      const body = res.json() as {
        ok: boolean;
        project: { id: string; slug: string; repo_path: string };
        workflow: { id: string };
      };
      assert.equal(body.ok, true);
      assert.equal(body.project.slug, "site-lancement");
      // Le repo isolé existe réellement : le lancement n'est pas déclaré OK
      // avant que le workspace ne soit provisionné.
      assert.equal(existsSync(body.project.repo_path), true);
      assert.equal(body.workflow, undefined);
      assert.equal(readFileSync(join(body.project.repo_path, "package.json"), "utf8").includes("node build.mjs"), true);
    } finally {
      await app.close();
    }
  });
});

describe("launchProject — provisionnement impossible", () => {
  it("refuse le lancement quand le dossier projet n'est pas un dossier réel", async () => {
    // Un lien symbolique préposé à l'emplacement du projet ferait suivre `git
    // init` hors de la racine autorisée : le provisionnement doit échouer, et
    // le lancement doit rendre l'erreur au lieu de créer un projet fantôme.
    const piege = projectDirFor("projet-piege");
    symlinkSync(TMP, piege, "dir");
    const result = await launchProject({
      user_id: "bibi",
      template_id: "web-blog",
      name: "Projet Piege",
      inputs: { description: "Présentation du site" },
    });
    assert.equal(result.ok, false);
    assert.match(String(result.error), /^provisionnement du repo projet impossible : /);
    assert.match(String(result.error), /lien symbolique|EEXIST/);
    assert.equal(result.project, undefined);
    assert.equal(result.workflow, undefined);
  });
});

process.on("exit", () => rmSync(TMP, { recursive: true, force: true }));
