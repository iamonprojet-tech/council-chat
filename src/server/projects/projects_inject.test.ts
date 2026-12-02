// Tests inject pour les endpoints PR2 : /api/projects (slug+repo) +
// /api/projects/:id/diff + /api/projects/:id/patches +
// /api/patches/:patchId/approve|reject.
//
// Comme pour auth_inject.test.ts, on utilise un DB sqlite tmp + un
// BOBY_PROJECTS_ROOT tmp pour ne pas polluer la prod.

import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

// realpath : repo_path est renvoyé canonique ; sous macOS tmpdir() est un alias (/var → /private/var).
const TMP = mkdtempSync(join(realpathSync(tmpdir()), "boby-projects-inject-test-"));
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, db, getProjectBySlug } = await import("../db.ts");
const { artifactDigest } = await import("./static_artifact.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let sessionCookie: string;

before(async () => {
  const built = await buildApp({ port: 9998 });
  app = built.app;
  await app.ready();
  const s = createAuthSession(SESSION_TTL);
  sessionCookie = `${SESSION_COOKIE}=${s.id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

type InjectResponse = Awaited<ReturnType<typeof app.inject>>;

function authedPost(url: string, body: unknown): Promise<InjectResponse> {
  return app.inject({
    method: "POST",
    url,
    headers: { cookie: sessionCookie, "content-type": "application/json" },
    payload: body as Record<string, unknown>,
  }) as Promise<InjectResponse>;
}

function authedGet(url: string): Promise<InjectResponse> {
  return app.inject({
    method: "GET",
    url,
    headers: { cookie: sessionCookie },
  }) as Promise<InjectResponse>;
}

describe("auth gates (sans cookie)", () => {
  for (const ep of [
    ["GET", "/api/projects"],
    ["POST", "/api/projects"],
    ["GET", "/api/projects/abc"],
    ["GET", "/api/projects/abc/diff"],
    ["GET", "/api/projects/abc/patches"],
    ["POST", "/api/projects/abc/patches"],
    ["POST", "/api/patches/abc/approve"],
    ["POST", "/api/patches/abc/reject"],
    ["GET", "/api/patches/abc"],
  ] as const) {
    it(`${ep[0]} ${ep[1]} → 401 sans cookie`, async () => {
      const r = await app.inject({ method: ep[0], url: ep[1] });
      assert.equal(r.statusCode, 401);
    });
  }
});

describe("POST /api/projects — création", () => {
  it("name requis", async () => {
    const r = await authedPost("/api/projects", {});
    assert.equal(r.statusCode, 400);
  });

  it("slug auto + repo init OK", async () => {
    const r = await authedPost("/api/projects", { name: "Mon Premier" });
    assert.equal(r.statusCode, 200);
    const p = r.json() as { slug: string; repo_path: string };
    assert.equal(p.slug, "mon-premier");
    assert.ok(p.repo_path.endsWith("/mon-premier/repo"));
    assert.ok(existsSync(p.repo_path));
    assert.ok(existsSync(join(p.repo_path, ".git")));
  });

  it("slug auto suffixé -2 si collision", async () => {
    await authedPost("/api/projects", { name: "Duplo" });
    const r = await authedPost("/api/projects", { name: "Duplo" });
    assert.equal(r.statusCode, 200);
    const p = r.json() as { slug: string };
    assert.equal(p.slug, "duplo-2");
  });

  it("provisionne deux dossiers distincts pour le même nom long", async () => {
    const stem = "a".repeat(62);
    const name = stem + " atelier";
    const first = await authedPost("/api/projects", { name });
    const second = await authedPost("/api/projects", { name });
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    assert.equal(first.json().slug, stem);
    assert.equal(second.json().slug, stem.slice(0, 61) + "-2");
    assert.ok(existsSync(first.json().repo_path) && existsSync(second.json().repo_path));
  });

  it("refuse une discussion sur un projet disparu ou archivé", async () => {
    const project = (await authedPost("/api/projects", { name: "Atelier archivé" })).json();
    const before = (await authedGet("/api/conversations")).json().conversations.length;
    assert.equal((await authedPost(`/api/projects/${project.id}/archive`, { archived: true })).statusCode, 200);
    for (const projectId of [project.id, randomUUID()]) {
      const response = await authedPost("/api/conversations", { title: "Construction", projectId });
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().error, "Projet actif introuvable.");
    }
    assert.equal((await authedGet("/api/conversations")).json().conversations.length, before);
  });

  it("slug explicite valide → projet créé avec ce slug", async () => {
    const r = await authedPost("/api/projects", { name: "Custom", slug: "my-custom-slug" });
    assert.equal(r.statusCode, 200);
    assert.equal((r.json() as { slug: string }).slug, "my-custom-slug");
  });

  it("slug explicite déjà pris → 409 Conflict", async () => {
    await authedPost("/api/projects", { name: "A", slug: "shared-slug" });
    const r = await authedPost("/api/projects", { name: "B", slug: "shared-slug" });
    assert.equal(r.statusCode, 409);
  });

  it("un dossier sans projet SQL reste réservé et ses fichiers sont conservés", async () => {
    const slug = "dossier-manuel-reserve";
    const directory = join(process.env.BOBY_PROJECTS_ROOT!, slug);
    mkdirSync(directory); writeFileSync(join(directory, "manuel.txt"), "travail du propriétaire\n");
    assert.equal(getProjectBySlug(slug), null);
    const r = await authedPost("/api/projects", { name: "Création concurrente", slug });
    assert.equal(r.statusCode, 409); assert.match(r.json().error, /déjà réservé/);
    assert.equal(getProjectBySlug(slug), null);
    assert.equal(readFileSync(join(directory, "manuel.txt"), "utf8"), "travail du propriétaire\n");
    assert.equal(existsSync(join(directory, "repo")), false);
  });

  it("slug dangereux → 400 invalide", async () => {
    // NB : `slug: ""` est traité comme "pas de slug fourni" → fallback auto,
    // pas un slug invalide. Cohérent avec `if (typeof b.slug === "string" && b.slug.length > 0)`.
    for (const bad of ["Foo", "../etc", "foo/bar", "foo.bar", "-foo", "foo-"]) {
      const r = await authedPost("/api/projects", { name: "X-dang", slug: bad });
      assert.equal(
        r.statusCode,
        400,
        `slug "${bad}" doit être rejeté (got ${r.statusCode})`,
      );
    }
  });

  it("repo créé reste sous BOBY_PROJECTS_ROOT (anti path-traversal)", async () => {
    const r = await authedPost("/api/projects", { name: "X", slug: "safe-traversal-check" });
    assert.equal(r.statusCode, 200);
    const p = r.json() as { repo_path: string };
    assert.ok(p.repo_path.startsWith(process.env.BOBY_PROJECTS_ROOT!));
  });
});

describe("aperçu statique à travers les protections de l'application complète", () => {
  it("sert la fixture authentifiée avec scripts interdits et conserve les protections des autres routes", async () => {
    const created = await authedPost("/api/projects", { name: "Aperçu protégé", slug: "apercu-protege" });
    assert.equal(created.statusCode, 200);
    const projectId = created.json().id; const buildId = randomUUID();
    const content = Buffer.from("<h1>Aperçu protégé</h1><script>parent.changed=true</script>");
    const file = { path: "index.html", content, sha256: createHash("sha256").update(content).digest("hex") };
    // Fixture de lecture : aucune construction Docker n'est revendiquée ici.
    db.prepare("INSERT INTO project_builds(id,project_id,request_key,status,created_at,manifest_sha256,artifact_bytes) VALUES(?,?,?,'succeeded',?,?,?)")
      .run(buildId, projectId, randomUUID(), new Date().toISOString(), artifactDigest([file]), content.length);
    db.prepare("INSERT INTO project_build_files(build_id,path,sha256,content) VALUES(?,?,?,?)").run(buildId, file.path, file.sha256, content);
    const url = `/api/projects/${projectId}/builds/${buildId}/preview/`;
    assert.equal((await app.inject(url)).statusCode, 401);
    const preview = await authedGet(url);
    assert.equal(preview.statusCode, 200); assert.equal(preview.body, content.toString());
    assert.match(String(preview.headers["content-security-policy"]), /sandbox allow-same-origin/);
    assert.match(String(preview.headers["content-security-policy"]), /script-src 'none'/);
    assert.equal(preview.headers["x-frame-options"], "SAMEORIGIN");
    assert.equal(preview.headers["referrer-policy"], "no-referrer");
    const normal = await authedGet("/api/health");
    assert.equal(normal.statusCode, 200); assert.equal(normal.headers["x-frame-options"], "DENY");
    assert.equal(normal.headers["referrer-policy"], "same-origin");
  });
});

describe("GET /api/projects/:id/diff", () => {
  let projectId: string;
  let repoPath: string;
  before(async () => {
    const r = await authedPost("/api/projects", { name: "DiffProj", slug: "diff-proj" });
    const p = r.json() as { id: string; repo_path: string };
    projectId = p.id;
    repoPath = p.repo_path;
  });

  it("404 si projet inconnu", async () => {
    const r = await authedGet("/api/projects/nope-no-such-id/diff");
    assert.equal(r.statusCode, 404);
  });

  it("diff vide après init", async () => {
    const r = await authedGet(`/api/projects/${projectId}/diff`);
    assert.equal(r.statusCode, 200);
    const body = r.json() as { head: string | null; diff: string; repoPath: string };
    assert.equal(body.diff, "");
    assert.ok(body.head && body.head.length >= 7);
    assert.equal(body.repoPath, repoPath);
  });
});

describe("Patches : POST + list + approve + reject", () => {
  let projectId: string;
  before(async () => {
    const r = await authedPost("/api/projects", { name: "PatchProj", slug: "patch-proj" });
    projectId = (r.json() as { id: string }).id;
  });

  it("POST /api/projects/:id/patches → crée patch pending", async () => {
    const r = await authedPost(`/api/projects/${projectId}/patches`, {
      title: "Fix typo in README",
      diff: "--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-helo\n+hello\n",
    });
    assert.equal(r.statusCode, 200);
    const p = r.json() as { id: string; status: string; title: string };
    assert.equal(p.status, "pending");
    assert.equal(p.title, "Fix typo in README");
  });

  it("title et diff requis", async () => {
    const r1 = await authedPost(`/api/projects/${projectId}/patches`, { diff: "x" });
    assert.equal(r1.statusCode, 400);
    const r2 = await authedPost(`/api/projects/${projectId}/patches`, { title: "x" });
    assert.equal(r2.statusCode, 400);
  });

  it("GET /api/projects/:id/patches → liste", async () => {
    const r = await authedGet(`/api/projects/${projectId}/patches`);
    assert.equal(r.statusCode, 200);
    const body = r.json() as { patches: Array<{ id: string; status: string }> };
    assert.ok(body.patches.length >= 1);
  });

  it("approve passe pending → approved (idempotent : 409 sur 2e)", async () => {
    const create = await authedPost(`/api/projects/${projectId}/patches`, {
      title: "T1",
      diff: "d1\n",
    });
    const pid = (create.json() as { id: string }).id;
    const r = await authedPost(`/api/patches/${pid}/approve`, { reason: "ok" });
    assert.equal(r.statusCode, 200);
    assert.equal((r.json() as { applied: boolean }).applied, false);
    const r2 = await authedPost(`/api/patches/${pid}/approve`, { reason: "again" });
    assert.equal(r2.statusCode, 409);
  });

  it("reject passe pending → rejected", async () => {
    const create = await authedPost(`/api/projects/${projectId}/patches`, {
      title: "T2",
      diff: "d2\n",
    });
    const pid = (create.json() as { id: string }).id;
    const r = await authedPost(`/api/patches/${pid}/reject`, { reason: "no" });
    assert.equal(r.statusCode, 200);
    // Vérifier l'état via GET
    const g = await authedGet(`/api/patches/${pid}`);
    assert.equal((g.json() as { status: string }).status, "rejected");
  });

  it("approve patch inexistant → 404", async () => {
    const r = await authedPost("/api/patches/no-such-id/approve", {});
    assert.equal(r.statusCode, 404);
  });
});
