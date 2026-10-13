// PR3 — tests inject endpoints.
// Couvre les vecteurs obligatoires Bibi non couverts par les unit tests :
//   - endpoints sans cookie → 401
//   - sandbox_active off → 403 sur /commands et /apply
//   - allowlist refus 403
//   - patch apply refusé si non approved → 409
//   - audit log produit
//   - aggregation council verdict (review wrapper)

import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-pr3-inject-"));
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
delete process.env.BOBY_SANDBOX_ACTIVE; // off par défaut, on prouve que write refusé
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const {
  createAuthSession,
  createPatchProposal,
  createProject,
  decidePatchProposal,
  listAuditEvents,
} = await import("../db.ts");
const { ensureRepoExists } = await import("./workspace.ts");
const { _internals } = await import("./review.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let sessionCookie: string;
let project: { id: string; slug: string; repo_path: string };

before(async () => {
  const built = await buildApp({ port: 9997 });
  app = built.app;
  await app.ready();
  const s = createAuthSession(SESSION_TTL);
  sessionCookie = `${SESSION_COOKIE}=${s.id}`;
  const repo = await ensureRepoExists("pr3-inject");
  const p = createProject("pr3-inject", null, undefined, "pr3-inject", repo);
  project = { id: p.id, slug: p.slug!, repo_path: p.repo_path! };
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
  return app.inject({ method: "GET", url, headers: { cookie: sessionCookie } }) as Promise<InjectResponse>;
}

describe("PR3 — auth gates (401 sans cookie)", () => {
  for (const ep of [
    ["GET", "/api/sandbox/status"],
    ["GET", "/api/projects/abc/commands"],
    ["POST", "/api/projects/abc/commands"],
    ["POST", "/api/patches/abc/review"],
    ["POST", "/api/patches/abc/apply"],
    ["GET", "/api/projects/abc/work-orders"],
    ["POST", "/api/projects/abc/work-orders"],
  ] as const) {
    it(`${ep[0]} ${ep[1]} → 401 sans cookie`, async () => {
      const r = await app.inject({ method: ep[0], url: ep[1] });
      assert.equal(r.statusCode, 401);
    });
  }
});

describe("PR3 — POST /api/projects/:id/commands", () => {
  it("404 si projet inconnu", async () => {
    const r = await authedPost("/api/projects/nope/commands", { commandKey: "git.status" });
    assert.equal(r.statusCode, 404);
  });

  it("400 si commandKey manquante", async () => {
    const r = await authedPost(`/api/projects/${project.id}/commands`, {});
    assert.equal(r.statusCode, 400);
  });

  it("403 si sandbox inactive (BOBY_SANDBOX_ACTIVE off par défaut)", async () => {
    const r = await authedPost(`/api/projects/${project.id}/commands`, { commandKey: "git.status" });
    assert.equal(r.statusCode, 403);
    const body = r.json() as { error: string };
    assert.ok(
      body.error.toLowerCase().includes("wired") ||
      body.error.toLowerCase().includes("sandbox") ||
      body.error.toLowerCase().includes("rootless"),
      `attendu wired/sandbox/rootless dans error, got: ${body.error}`,
    );
  });

  it("403 si commandKey hors allowlist (sandbox on)", async () => {
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    try {
      const r = await authedPost(`/api/projects/${project.id}/commands`, { commandKey: "rm.rf" });
      assert.equal(r.statusCode, 403);
    } finally {
      delete process.env.BOBY_SANDBOX_ACTIVE;
    }
  });

  it("GET /commands liste l'allowlist (authed)", async () => {
    const r = await authedGet(`/api/projects/${project.id}/commands`);
    assert.equal(r.statusCode, 200);
    const body = r.json() as { allowlist: string[] };
    assert.ok(Array.isArray(body.allowlist));
    assert.ok(body.allowlist.includes("git.status"));
    assert.ok(body.allowlist.includes("npm.test"));
  });
});

describe("PR3 — POST /api/patches/:id/apply", () => {
  it("404 si patch inconnu", async () => {
    const r = await authedPost("/api/patches/no-such-id/apply", {});
    assert.equal(r.statusCode, 404);
  });

  it("409 si patch non approved", async () => {
    const patch = createPatchProposal({
      projectId: project.id, title: "T", diffText: "x\n",
    });
    const r = await authedPost(`/api/patches/${patch.id}/apply`, {});
    assert.equal(r.statusCode, 409);
  });

  it("409 si patch approved sans preuve, avant le contrôle du lifecycle", async () => {
    const patch = createPatchProposal({
      projectId: project.id, title: "T", diffText: "x\n",
    });
    decidePatchProposal(patch.id, "approved", null);
    delete process.env.BOBY_SANDBOX_ACTIVE;
    const r = await authedPost(`/api/patches/${patch.id}/apply`, {});
    assert.equal(r.statusCode, 409);
    const body = r.json() as { error: string };
    assert.match(body.error, /preuve de vérification/);
  });

  it("un body HTTP ne peut ni fabriquer une preuve ni désactiver sa vérification", async () => {
    const patch = createPatchProposal({ projectId: project.id, title: "forged HTTP proof", diffText: "x\n", verification: "verified" });
    decidePatchProposal(patch.id, "approved", null);
    const r = await authedPost(`/api/patches/${patch.id}/apply`, {
      verification: "verified", receipt: { patchId: patch.id, verified: true },
      skipBaseRefCheck: true, writeEnabledOverride: true, allowUnverified: true,
    });
    assert.equal(r.statusCode, 409);
    assert.match(r.json().error, /preuve de vérification/);
    assert.equal(listAuditEvents(50).some(e => e.kind === "patch.applied" && e.payload.patchId === patch.id), false);
  });
});

describe("PR3 — work orders", () => {
  it("création work order minimum", async () => {
    const r = await authedPost(`/api/projects/${project.id}/work-orders`, {
      title: "Implémenter login",
      goal: "POST /auth/login retourne 200 avec un token valide",
      assignedAgent: "claude",
    });
    assert.equal(r.statusCode, 200);
    const wo = r.json() as { id: string; status: string };
    assert.equal(wo.status, "draft");
    // Liste
    const list = await authedGet(`/api/projects/${project.id}/work-orders`);
    const body = list.json() as { workOrders: Array<{ title: string }> };
    assert.ok(body.workOrders.some((w) => w.title === "Implémenter login"));
  });

  it("title et goal requis", async () => {
    const r1 = await authedPost(`/api/projects/${project.id}/work-orders`, { title: "x" });
    assert.equal(r1.statusCode, 400);
    const r2 = await authedPost(`/api/projects/${project.id}/work-orders`, { goal: "x" });
    assert.equal(r2.statusCode, 400);
  });
});

describe("PR3 — audit events", () => {
  it("audit event project.command.executed n'est PAS inséré si write refusé (rapport implicite)", async () => {
    // Côté commande refusée pour sandbox off : le runner n'est jamais appelé,
    // donc pas d'event 'executed'. Seule la 403 est retournée — pas de
    // pollution audit avec des tentatives.
    const before = listAuditEvents(500).filter((e) => e.kind === "project.command.executed").length;
    await authedPost(`/api/projects/${project.id}/commands`, { commandKey: "git.status" });
    const after = listAuditEvents(500).filter((e) => e.kind === "project.command.executed").length;
    assert.equal(after, before, "aucun audit project.command.executed pour requête refusée");
  });

  it("audit event project.work_order.created inséré", async () => {
    const before = listAuditEvents(500).filter((e) => e.kind === "project.work_order.created").length;
    await authedPost(`/api/projects/${project.id}/work-orders`, {
      title: "audit-test",
      goal: "verify audit",
    });
    const after = listAuditEvents(500).filter((e) => e.kind === "project.work_order.created").length;
    assert.equal(after, before + 1);
  });
});

describe("PR3 — review verdict aggregation", () => {
  it("BLOCK > WARN > PASS > ERROR", () => {
    assert.equal(_internals.aggregateVerdict(["PASS", "BLOCK"]), "BLOCK");
    assert.equal(_internals.aggregateVerdict(["PASS", "WARN"]), "WARN");
    assert.equal(_internals.aggregateVerdict(["PASS", "PASS"]), "PASS");
    assert.equal(_internals.aggregateVerdict(["ERROR", "ERROR"]), "ERROR");
    assert.equal(_internals.aggregateVerdict(["ERROR", "PASS"]), "PASS");
    assert.equal(_internals.aggregateVerdict([]), "ERROR");
  });
});

describe("PR5 — sandbox status endpoint (authed, shape étendue)", () => {
  it("expose shape PR5 complète (optIn/dockerAvailable/dockerRootless/imageAvailable/wired/writeEnabled)", async () => {
    const r = await authedGet("/api/sandbox/status");
    assert.equal(r.statusCode, 200);
    const body = r.json() as {
      optIn: boolean;
      dockerAvailable: boolean;
      dockerRootless: boolean;
      workspaceImageAvailable: boolean;
      realWorkspaceSandboxWired: boolean;
      lifecycleReady: boolean;
      writeEnabled: boolean;
    };
    for (const k of ["optIn", "dockerAvailable", "dockerRootless", "workspaceImageAvailable", "realWorkspaceSandboxWired", "lifecycleReady", "writeEnabled"] as const) {
      assert.equal(typeof body[k], "boolean", `${k} doit être boolean`);
    }
    assert.equal(body.realWorkspaceSandboxWired, true);
    assert.equal(body.lifecycleReady, false, "mutateurs Docker hors lifecycle interdits");
    // En CI : sous-checks runtime manquants → writeEnabled false
    assert.equal(body.writeEnabled, false);
  });

  it("writeEnabled reste false même avec BOBY_SANDBOX_ACTIVE=true (rootless/image manquants)", async () => {
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    try {
      const r = await authedGet("/api/sandbox/status");
      const body = r.json() as { optIn: boolean; writeEnabled: boolean; realWorkspaceSandboxWired: boolean; lifecycleReady: boolean };
      assert.equal(body.optIn, true);
      assert.equal(body.realWorkspaceSandboxWired, true);
      assert.equal(body.lifecycleReady, false);
      assert.equal(body.writeEnabled, false, "opt-in seul ne suffit pas");
    } finally {
      delete process.env.BOBY_SANDBOX_ACTIVE;
    }
  });
});

describe("PR5 — opt-in + Docker manquant → refus sur /commands et /apply", () => {
  it("/commands renvoie 403 WriteRefusedError", async () => {
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    try {
      const r = await authedPost(`/api/projects/${project.id}/commands`, {
        commandKey: "git.status",
      });
      assert.equal(r.statusCode, 403);
      const body = r.json() as { error: string };
      // Message peut varier : "Docker injoignable" / "rootful refusé" / "image introuvable"
      assert.ok(
        body.error.toLowerCase().includes("docker") ||
        body.error.toLowerCase().includes("rootless") ||
        body.error.toLowerCase().includes("image") ||
        body.error.toLowerCase().includes("sandbox") ||
        body.error.toLowerCase().includes("wired"),
        `attendu raison gating dans error, got: ${body.error}`,
      );
    } finally {
      delete process.env.BOBY_SANDBOX_ACTIVE;
    }
  });

  it("/apply ne transforme pas l'opt-in Docker en preuve de vérification", async () => {
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    try {
      const patch = createPatchProposal({
        projectId: project.id, title: "T", diffText: "x\n",
      });
      decidePatchProposal(patch.id, "approved", null);
      const r = await authedPost(`/api/patches/${patch.id}/apply`, {});
      assert.equal(r.statusCode, 409);
      const body = r.json() as { error: string };
      assert.match(body.error, /preuve de vérification/);
    } finally {
      delete process.env.BOBY_SANDBOX_ACTIVE;
    }
  });
});
