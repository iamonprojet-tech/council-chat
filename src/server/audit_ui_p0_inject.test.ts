// Audit UI 2026-08-10 — non-régression des correctifs P0 côté serveur.
//
// Chacun de ces tests ÉCHOUE sans le correctif correspondant :
//   #1 seed de l'allowlist au boot + refus explicite à la génération d'un WO
//      sur un chemin hors allowlist (avant : le WO partait et mourait au run) ;
//   #4 GET /api/terminal/status répond même terminal désactivé (avant : 404,
//      d'où le message trompeur « lance avec BOBY_TERMINAL_ENABLED=1 ») ;
//   #6 GET /api/workflows/:id/steps (avant : 404).

import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-audit-ui-p0-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
delete process.env.BOBY_TERMINAL_ENABLED; // terminal OFF : c'est le cas testé
delete process.env.EXECUTOR_ALLOWED_ROOTS;

const ALLOWED = join(TMP, "allowed-project");
const OUTSIDE = join(TMP, "outside-project");
mkdirSync(ALLOWED, { recursive: true });
mkdirSync(OUTSIDE, { recursive: true });

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("./app.ts");
const { createAuthSession, createConversation, setSetting } = await import("./db.ts");
const { allowedRoots, seedAllowedRootsAtBoot, isPathAllowed } = await import("./executor.ts");
const { createWorkflow, updateStep } = await import("./workflows/store.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9993 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe("#1 — seed de l'allowlist executor au boot", () => {
  it("amorce le dossier courant quand l'allowlist est vide", () => {
    setSetting("executor_allowed_roots", "");
    assert.equal(allowedRoots().length, 0, "précondition : allowlist vide");

    const seeded = seedAllowedRootsAtBoot(ALLOWED);

    assert.deepEqual(seeded.length, 1);
    assert.ok(isPathAllowed(ALLOWED), "le dossier amorcé doit être autorisé");
  });

  it("ne touche à rien quand une racine existe déjà (jamais destructif)", () => {
    setSetting("executor_allowed_roots", OUTSIDE);
    const before = allowedRoots();

    const seeded = seedAllowedRootsAtBoot(ALLOWED);

    assert.deepEqual(seeded, [], "aucun ajout attendu");
    assert.deepEqual(allowedRoots(), before, "allowlist inchangée");
  });

  it("respecte l'opt-out BOBY_EXECUTOR_SEED_ROOTS=0", () => {
    setSetting("executor_allowed_roots", "");
    process.env.BOBY_EXECUTOR_SEED_ROOTS = "0";
    try {
      assert.deepEqual(seedAllowedRootsAtBoot(ALLOWED), []);
      assert.equal(allowedRoots().length, 0);
    } finally {
      delete process.env.BOBY_EXECUTOR_SEED_ROOTS;
    }
  });
});

describe("#1 — POST /api/workorder refuse un chemin hors allowlist", () => {
  before(() => {
    setSetting("executor_allowed_roots", ALLOWED);
  });

  it("répond une erreur actionnable AVANT toute génération", async () => {
    const conv = createConversation("wo-guard", "direct", null);
    const res = await app.inject({
      method: "POST",
      url: "/api/workorder",
      headers: { cookie, "content-type": "application/json" },
      payload: { conversationId: conv.id, projectPath: OUTSIDE },
    });

    const body = res.json() as { ok: boolean; errors?: string[] };
    assert.equal(body.ok, false);
    const joined = (body.errors ?? []).join(" ");
    assert.match(joined, /hors allowlist/i);
    assert.match(joined, /Dossiers autorisés/i, "doit nommer les racines connues");
  });

  it("refuse une cible vide et Gemini avant tout appel de génération", async () => {
    const conv = createConversation("wo-empty", "direct", null);
    const empty = await app.inject({
      method: "POST",
      url: "/api/workorder",
      headers: { cookie, "content-type": "application/json" },
      payload: { conversationId: conv.id, projectPath: "" },
    });
    assert.equal((empty.json() as { ok: boolean }).ok, false);
    assert.match(JSON.stringify(empty.json()), /dossier projet cible requis/i);

    const unsupported = await app.inject({
      method: "POST",
      url: "/api/workorder",
      headers: { cookie, "content-type": "application/json" },
      payload: { conversationId: conv.id, projectPath: ALLOWED, executor: "gemini" },
    });
    assert.equal((unsupported.json() as { ok: boolean }).ok, false);
    assert.match(JSON.stringify(unsupported.json()), /exécutant indisponible/i);
  });

  it("signale un dossier inexistant distinctement", async () => {
    const conv = createConversation("wo-missing", "direct", null);
    const res = await app.inject({
      method: "POST",
      url: "/api/workorder",
      headers: { cookie, "content-type": "application/json" },
      payload: { conversationId: conv.id, projectPath: join(TMP, "nope") },
    });

    const body = res.json() as { ok: boolean; errors?: string[] };
    assert.equal(body.ok, false);
    assert.match((body.errors ?? []).join(" "), /n'existe pas/i);
  });
});

describe("DELETE /api/settings/allowed-root valide et cible exactement la racine", () => {
  it("refuse un sous-dossier et conserve la racine", async () => {
    setSetting("executor_allowed_roots", ALLOWED);
    const child = join(ALLOWED, "child");
    mkdirSync(child, { recursive: true });
    const res = await app.inject({
      method: "DELETE",
      url: "/api/settings/allowed-root",
      headers: { cookie, "content-type": "application/json" },
      payload: { path: child },
    });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(allowedRoots(), [ALLOWED]);
  });

  it("permet de retirer exactement une racine devenue introuvable", async () => {
    const missingRoot = join(TMP, "missing-root");
    setSetting("executor_allowed_roots", missingRoot);
    const res = await app.inject({
      method: "DELETE",
      url: "/api/settings/allowed-root",
      headers: { cookie, "content-type": "application/json" },
      payload: { path: missingRoot },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(allowedRoots(), []);
  });

  it("supprime la racine canonique exacte", async () => {
    setSetting("executor_allowed_roots", ALLOWED);
    const res = await app.inject({
      method: "DELETE",
      url: "/api/settings/allowed-root",
      headers: { cookie, "content-type": "application/json" },
      payload: { path: ALLOWED },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(allowedRoots(), []);
  });
});

describe("#4 — GET /api/terminal/status", () => {
  it("répond 200 avec enabled=false et la raison quand le terminal est off", async () => {
    const res = await app.inject({ method: "GET", url: "/api/terminal/status", headers: { cookie } });

    assert.equal(res.statusCode, 200, "la route ne doit PAS être un 404");
    const body = res.json() as { ok: boolean; enabled: boolean; reason: string | null };
    assert.equal(body.enabled, false);
    assert.match(body.reason ?? "", /BOBY_TERMINAL_ENABLED/);
  });

  it("reste protégée par l'auth", async () => {
    const res = await app.inject({ method: "GET", url: "/api/terminal/status" });
    assert.equal(res.statusCode, 401);
  });
});

describe("#6 — GET /api/workflows/:id/steps", () => {
  it("renvoie les étapes du workflow", async () => {
    const wf = createWorkflow({
      user_id: "bibi",
      title: "audit-ui-steps",
      goal: "{}",
      dag: [
        { index: 0, tool_id: "fs.write", args: {}, depends_on: [], description: "écrit", requires_confirm: false },
        { index: 1, tool_id: "git.status", args: {}, depends_on: [0], description: "vérifie", requires_confirm: false },
      ],
      initial_status: "planned",
    });
    updateStep(wf.id, 0, { status: "done" });

    const res = await app.inject({
      method: "GET",
      url: `/api/workflows/${wf.id}/steps`,
      headers: { cookie },
    });

    assert.equal(res.statusCode, 200, "la route ne doit PAS être un 404");
    const body = res.json() as { ok: boolean; steps: Array<{ tool_id: string; status: string }> };
    assert.equal(body.ok, true);
    assert.equal(body.steps.length, 2);
    assert.equal(body.steps[0].status, "done");
    assert.equal(body.steps[1].tool_id, "git.status");
  });

  it("renvoie 404 sur un workflow inconnu", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/workflows/inconnu-xyz/steps",
      headers: { cookie },
    });
    assert.equal(res.statusCode, 404);
  });
});
