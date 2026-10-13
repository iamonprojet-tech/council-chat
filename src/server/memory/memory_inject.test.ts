// PR4 — tests inject endpoints memory + injection prompt agent.

import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-memory-inject-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const {
  createAuthSession,
  createProject,
  listAuditEvents,
} = await import("../db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let sessionCookie: string;
let projectA: { id: string; slug: string };
let projectB: { id: string; slug: string };

before(async () => {
  const built = await buildApp({ port: 9996 });
  app = built.app;
  await app.ready();
  const s = createAuthSession(SESSION_TTL);
  sessionCookie = `${SESSION_COOKIE}=${s.id}`;
  const a = createProject("memA", null, undefined, "mem-a", null);
  const b = createProject("memB", null, undefined, "mem-b", null);
  projectA = { id: a.id, slug: a.slug! };
  projectB = { id: b.id, slug: b.slug! };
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

describe("PR4 — auth gates (sans cookie → 401)", () => {
  for (const ep of [
    ["GET", "/api/memory/status"],
    ["GET", "/api/projects/abc/memory"],
    ["POST", "/api/projects/abc/memory"],
    ["GET", "/api/projects/abc/memory/search?q=x"],
    ["GET", "/api/projects/abc/memory/context"],
    ["POST", "/api/projects/abc/memory/from-message"],
    ["GET", "/api/memory/abc"],
    ["POST", "/api/memory/abc/archive"],
    ["POST", "/api/memory/abc/activate"],
    ["POST", "/api/memory/abc/supersede"],
  ] as const) {
    it(`${ep[0]} ${ep[1]} → 401`, async () => {
      const r = await app.inject({ method: ep[0], url: ep[1] });
      assert.equal(r.statusCode, 401);
    });
  }
});

describe("PR4 — create memory item (POST /api/projects/:id/memory)", () => {
  it("404 si projet inconnu", async () => {
    const r = await authedPost("/api/projects/nope/memory", {
      kind: "decision", title: "T", content: "C", sourceType: "manual",
    });
    assert.equal(r.statusCode, 404);
  });

  it("400 si kind invalide", async () => {
    const r = await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "banana", title: "T", content: "C", sourceType: "manual",
    });
    assert.equal(r.statusCode, 400);
  });

  it("400 si title manquant", async () => {
    const r = await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "fact", content: "C", sourceType: "manual",
    });
    assert.equal(r.statusCode, 400);
  });

  it("crée un item active (sourceType=manual)", async () => {
    const r = await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "decision",
      title: "Use Tailscale not CF Tunnel",
      content: "Décision : Tailscale only, audit AUTH_HARDENING §1.1",
      sourceType: "manual",
    });
    assert.equal(r.statusCode, 200);
    const it = r.json() as { id: string; status: string; project_id: string };
    assert.equal(it.status, "active");
    assert.equal(it.project_id, projectA.id);
    const persisted = await authedGet(`/api/projects/${projectA.id}/memory?source=manual`);
    assert.equal(persisted.statusCode, 200);
    assert.ok(
      (persisted.json() as { items: Array<{ id: string }> }).items.some((item) => item.id === it.id),
      "la création doit être relisible depuis la source persistée",
    );
  });

  it("audit memory.created produit", async () => {
    const before = listAuditEvents(500).filter((e) => e.kind === "memory.created").length;
    await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "fact", title: "T-audit", content: "x", sourceType: "manual",
    });
    const after = listAuditEvents(500).filter((e) => e.kind === "memory.created").length;
    assert.equal(after, before + 1);
  });
});

describe("PR4 — GET /api/projects/:id/memory + filtres", () => {
  before(async () => {
    await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "convention", title: "Tabs over spaces", content: "tabs", sourceType: "manual",
    });
    await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "gotcha", title: "Beware of Date.now()", content: "race", sourceType: "manual",
    });
  });

  it("liste tous les items active", async () => {
    const r = await authedGet(`/api/projects/${projectA.id}/memory`);
    assert.equal(r.statusCode, 200);
    const body = r.json() as { items: Array<{ kind: string }> };
    assert.ok(body.items.length >= 2);
  });

  it("filtre par kind=convention", async () => {
    const r = await authedGet(`/api/projects/${projectA.id}/memory?kind=convention`);
    const body = r.json() as { items: Array<{ kind: string }> };
    assert.ok(body.items.every((i) => i.kind === "convention"));
  });

  it("filtre par status, kind et source=message", async () => {
    await authedPost(`/api/projects/${projectA.id}/memory/from-message`, {
      messageId: "msg-filter-api",
      kind: "gotcha",
      title: "API FILTER NONCE",
      content: "source message",
      status: "draft",
    });
    const r = await authedGet(
      `/api/projects/${projectA.id}/memory?status=draft&kind=gotcha&source=message`,
    );
    assert.equal(r.statusCode, 200);
    const body = r.json() as { items: Array<{ status: string; kind: string; source_type: string }> };
    assert.ok(body.items.length >= 1);
    assert.ok(body.items.every((item) =>
      item.status === "draft" && item.kind === "gotcha" && item.source_type === "message"));
  });

  for (const query of ["status=unknown", "kind=unknown", "source=unknown"]) {
    it(`rejette explicitement le filtre invalide ${query}`, async () => {
      const r = await authedGet(`/api/projects/${projectA.id}/memory?${query}`);
      assert.equal(r.statusCode, 400);
      assert.match((r.json() as { error: string }).error, /filtre .* invalide/);
    });
  }

  it("project isolation : projetB ne voit pas les items de projetA", async () => {
    const r = await authedGet(`/api/projects/${projectB.id}/memory`);
    const body = r.json() as { items: unknown[] };
    assert.equal(body.items.length, 0, "projet B vide");
  });
});

describe("PR4 — GET /memory/search", () => {
  it("400 si q manquant", async () => {
    const r = await authedGet(`/api/projects/${projectA.id}/memory/search`);
    assert.equal(r.statusCode, 400);
  });

  it("trouve par mot du title", async () => {
    const r = await authedGet(`/api/projects/${projectA.id}/memory/search?q=Tailscale`);
    assert.equal(r.statusCode, 200);
    const body = r.json() as { items: Array<{ title: string }>; ftsAvailable: boolean };
    assert.ok(body.items.length >= 1);
    assert.ok(body.items.some((i) => i.title.includes("Tailscale")));
  });

  it("applique aussi les filtres kind et source pendant une recherche", async () => {
    await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "decision", title: "SEARCHFILTERAPI manual", content: "manual", sourceType: "manual",
    });
    await authedPost(`/api/projects/${projectA.id}/memory/from-message`, {
      messageId: "msg-search-filter",
      kind: "fact",
      title: "SEARCHFILTERAPI message",
      content: "message",
      status: "active",
    });
    const r = await authedGet(
      `/api/projects/${projectA.id}/memory/search?q=SEARCHFILTERAPI&status=active&kind=fact&source=message`,
    );
    assert.equal(r.statusCode, 200);
    const body = r.json() as { items: Array<{ title: string; kind: string; source_type: string }> };
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].title, "SEARCHFILTERAPI message");
  });

  for (const filter of ["status=unknown", "kind=unknown", "source=unknown"]) {
    it(`rejette explicitement le filtre de recherche invalide ${filter}`, async () => {
      const r = await authedGet(`/api/projects/${projectA.id}/memory/search?q=Tailscale&${filter}`);
      assert.equal(r.statusCode, 400);
      assert.match((r.json() as { error: string }).error, /filtre .* invalide/);
    });
  }

  it("project isolation", async () => {
    const r = await authedGet(`/api/projects/${projectB.id}/memory/search?q=Tailscale`);
    const body = r.json() as { items: unknown[] };
    assert.equal(body.items.length, 0);
  });
});

describe("PR4 — context pack endpoint", () => {
  it("inclut citations et items active uniquement", async () => {
    const r = await authedGet(`/api/projects/${projectA.id}/memory/context?maxItems=10`);
    assert.equal(r.statusCode, 200);
    const body = r.json() as { text: string; itemIds: string[]; truncated: boolean };
    assert.ok(body.text.includes("Project Memory"));
    assert.ok(body.text.includes("[memory:"));
    assert.ok(body.itemIds.length > 0);
  });

  it("project sans items → text vide", async () => {
    const r = await authedGet(`/api/projects/${projectB.id}/memory/context`);
    const body = r.json() as { text: string; itemIds: string[] };
    assert.equal(body.text, "");
    assert.equal(body.itemIds.length, 0);
  });
});

describe("PR4 — archive + supersede + activate + from-message", () => {
  it("archive marque archived + audit memory.archived", async () => {
    const create = await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "fact", title: "to-archive", content: "x", sourceType: "manual",
    });
    const pid = (create.json() as { id: string }).id;
    const r = await authedPost(`/api/memory/${pid}/archive`, {});
    assert.equal(r.statusCode, 200);
    const evs = listAuditEvents(500).filter((e) => e.kind === "memory.archived");
    assert.ok(evs.length >= 1);
    // 2e archive → 409
    const r2 = await authedPost(`/api/memory/${pid}/archive`, {});
    assert.equal(r2.statusCode, 409);
  });

  it("from-message crée draft (validation Bibi obligatoire)", async () => {
    const r = await authedPost(`/api/projects/${projectA.id}/memory/from-message`, {
      messageId: "msg-fake-id",
      kind: "gotcha",
      title: "Agent claims foo()",
      content: "Agent a dit que foo() lock le DB",
    });
    assert.equal(r.statusCode, 200);
    const it = r.json() as { status: string; source_type: string; source_id: string };
    assert.equal(it.status, "draft", "draft par défaut — Bibi valide pour active");
    assert.equal(it.source_type, "message");
    assert.equal(it.source_id, "msg-fake-id");
  });

  it("activate fait draft → active", async () => {
    const create = await authedPost(`/api/projects/${projectA.id}/memory/from-message`, {
      messageId: "m2", kind: "fact", title: "T", content: "C",
    });
    const pid = (create.json() as { id: string }).id;
    const r = await authedPost(`/api/memory/${pid}/activate`, {});
    assert.equal(r.statusCode, 200);
    const get = await authedGet(`/api/memory/${pid}`);
    assert.equal((get.json() as { status: string }).status, "active");
  });

  it("supersede crée new + marque old superseded + audit", async () => {
    const create = await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "decision", title: "OLD decision", content: "v1", sourceType: "manual",
    });
    const oldId = (create.json() as { id: string }).id;
    const r = await authedPost(`/api/memory/${oldId}/supersede`, {
      newItem: { kind: "decision", title: "NEW decision", content: "v2", sourceType: "manual" },
    });
    assert.equal(r.statusCode, 200);
    const body = r.json() as { old: { status: string }; new: { supersedes_id: string } };
    assert.equal(body.old.status, "superseded");
    assert.equal(body.new.supersedes_id, oldId);
    const evs = listAuditEvents(500).filter((e) => e.kind === "memory.superseded");
    assert.ok(evs.length >= 1);
  });

  it("supersede d'un item archived → 409", async () => {
    const create = await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "fact", title: "T", content: "x", sourceType: "manual",
    });
    const pid = (create.json() as { id: string }).id;
    await authedPost(`/api/memory/${pid}/archive`, {});
    const r = await authedPost(`/api/memory/${pid}/supersede`, {
      newItem: { kind: "fact", title: "v2", content: "y", sourceType: "manual" },
    });
    assert.equal(r.statusCode, 409);
  });
});

describe("PR4 — /api/memory/status diagnostic", () => {
  it("expose ftsAvailable et kinds/statuses", async () => {
    const r = await authedGet("/api/memory/status");
    assert.equal(r.statusCode, 200);
    const body = r.json() as { ftsAvailable: boolean; kinds: string[]; statuses: string[] };
    assert.equal(typeof body.ftsAvailable, "boolean");
    assert.ok(body.kinds.includes("decision"));
    assert.ok(body.statuses.includes("active"));
  });
});

describe("PR4 — supersede project isolation (anti cross-project)", () => {
  it("supersede force le project_id au project de l'old item", async () => {
    const create = await authedPost(`/api/projects/${projectA.id}/memory`, {
      kind: "fact", title: "isol", content: "x", sourceType: "manual",
    });
    const oldId = (create.json() as { id: string }).id;
    const r = await authedPost(`/api/memory/${oldId}/supersede`, {
      newItem: {
        kind: "fact", title: "isol-new", content: "y", sourceType: "manual",
        // tentative de leak (ignoré côté endpoint — on force project du old)
        projectId: projectB.id,
      },
    });
    assert.equal(r.statusCode, 200);
    const body = r.json() as { new: { project_id: string } };
    assert.equal(body.new.project_id, projectA.id, "new item DOIT être sur projet A, pas B");
  });
});
