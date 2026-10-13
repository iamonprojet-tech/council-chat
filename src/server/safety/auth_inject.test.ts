// Tests inject pour les routes auth introduites par AH2/AH3/AH4 + health/agents.
//
// On utilise un DB sqlite temporaire (BOBY_DB_PATH) pour ne pas polluer la
// vraie base, et on N'APPELLE JAMAIS ensureAuthToken/rotateAuthToken — ces
// fonctions écrivent dans le Keychain macOS et casseraient l'install de
// dev/CI. Pour tester les routes authed on injecte la session directement
// en DB (pattern existant cf smoke.ts §17).

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-auth-inject-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, listAuditEvents } = await import("../db.ts");
const { getConnector, listConnectors } = await import("../connectors/registry.ts");
const { AUTH_GUARDS_CONFIG } = await import("./auth_guards.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];

before(async () => {
  const built = await buildApp({ port: 9999 });
  app = built.app;
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe("AH3 — lockout bruteforce sur /api/auth/login", () => {
  it("après FAIL_THRESHOLD échecs, la N+1ème tentative renvoie 429 + Retry-After", async () => {
    // Threshold = 5. On envoie 5 mauvais logins → tous 401.
    // Le 6e doit être bloqué par le hook lockout AVANT verify, donc 429.
    const threshold = AUTH_GUARDS_CONFIG.FAIL_THRESHOLD;
    for (let i = 0; i < threshold; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { token: `bad-token-${i}` },
        remoteAddress: "10.20.30.40",
      });
      assert.equal(r.statusCode, 401, `tentative ${i + 1} doit être 401`);
    }
    const blocked = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { token: "another-bad-token" },
      remoteAddress: "10.20.30.40",
    });
    assert.equal(blocked.statusCode, 429, "post-lockout doit être 429");
    assert.ok(
      blocked.headers["retry-after"],
      "header Retry-After doit être présent",
    );
    const ra = Number(blocked.headers["retry-after"]);
    assert.ok(ra > 0 && ra <= 300, `Retry-After raisonnable (got ${ra})`);
  });

  it("audit event auth.bruteforce.detected est inséré une fois", async () => {
    const events = listAuditEvents(500);
    const bf = events.filter((e) => e.kind === "auth.bruteforce.detected");
    assert.ok(bf.length >= 1, "au moins un event bruteforce");
  });

  it("autre IP n'est pas affectée par le lockout précédent", async () => {
    // L'IP 10.20.30.40 est lockée par le test précédent mais 192.168.1.1
    // doit pouvoir tenter normalement (et obtenir 401 sur bad token).
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { token: "bad-token" },
      remoteAddress: "192.168.1.1",
    });
    assert.equal(r.statusCode, 401, "IP différente doit toujours pouvoir tenter");
  });
});

describe("AH4 — /api/auth/sessions", () => {
  it("refuse 401 sans cookie auth", async () => {
    const r = await app.inject({ method: "GET", url: "/api/auth/sessions" });
    assert.equal(r.statusCode, 401);
  });

  it("retourne les sessions actives avec session injectée", async () => {
    const session = createAuthSession(SESSION_TTL, {
      ip: "100.64.0.5",
      userAgent: "test-ua",
    });
    const r = await app.inject({
      method: "GET",
      url: "/api/auth/sessions",
      headers: { cookie: `${SESSION_COOKIE}=${session.id}` },
    });
    assert.equal(r.statusCode, 200);
    const body = r.json() as { sessions: Array<{ idPrefix: string; ip: string; isCurrent: boolean }> };
    assert.ok(Array.isArray(body.sessions));
    const current = body.sessions.find((s) => s.isCurrent);
    assert.ok(current, "session courante doit être marquée isCurrent");
    assert.equal(current!.idPrefix, session.id.slice(0, 8));
    assert.equal(current!.ip, "100.64.0.5");
  });
});

describe("AH4 — /api/auth/sessions/revoke", () => {
  it("refuse 401 sans auth", async () => {
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/sessions/revoke",
      payload: { idPrefix: "deadbeef" },
    });
    assert.equal(r.statusCode, 401);
  });

  it("révoque une session existante via préfixe", async () => {
    const authSession = createAuthSession(SESSION_TTL);
    const targetSession = createAuthSession(SESSION_TTL);
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/sessions/revoke",
      headers: { cookie: `${SESSION_COOKIE}=${authSession.id}` },
      payload: { idPrefix: targetSession.id.slice(0, 8) },
    });
    assert.equal(r.statusCode, 200);
    assert.equal(
      r.json().revokedIdPrefix,
      targetSession.id.slice(0, 8),
    );
    // La session révoquée n'apparaît plus dans la liste active
    const list = await app.inject({
      method: "GET",
      url: "/api/auth/sessions",
      headers: { cookie: `${SESSION_COOKIE}=${authSession.id}` },
    });
    const sessions = (list.json() as { sessions: Array<{ idPrefix: string }> }).sessions;
    assert.ok(
      !sessions.find((s) => s.idPrefix === targetSession.id.slice(0, 8)),
      "session révoquée doit disparaître de la liste",
    );
  });

  it("retourne 400 si idPrefix trop court", async () => {
    const session = createAuthSession(SESSION_TTL);
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/sessions/revoke",
      headers: { cookie: `${SESSION_COOKIE}=${session.id}` },
      payload: { idPrefix: "abc" },
    });
    assert.equal(r.statusCode, 400);
  });
});

describe("AH2 — /api/auth/rotate", () => {
  it("refuse 401 sans auth", async () => {
    // On ne teste PAS le succès (écrirait dans le Keychain). On vérifie juste
    // que la route est protégée par le hook d'auth.
    const r = await app.inject({ method: "POST", url: "/api/auth/rotate" });
    assert.equal(r.statusCode, 401);
  });
});

describe("/api/health/agents (endpoint agrégé)", () => {
  it("refuse 401 sans auth", async () => {
    const r = await app.inject({ method: "GET", url: "/api/health/agents" });
    assert.equal(r.statusCode, 401);
  });

  it("avec session valide → 200 + { ok, ts, agents[] }", async () => {
    const session = createAuthSession(SESSION_TTL);
    const r = await app.inject({
      method: "GET",
      url: "/api/health/agents",
      headers: { cookie: `${SESSION_COOKIE}=${session.id}` },
    });
    assert.equal(r.statusCode, 200);
    const body = r.json() as {
      ok: boolean;
      ts: string;
      agents: Array<{ id: string; ok: boolean; latencyMs: number; tier: number }>;
    };
    assert.equal(typeof body.ok, "boolean");
    assert.ok(typeof body.ts === "string" && body.ts.length > 0);
    assert.ok(Array.isArray(body.agents));
    assert.ok(body.agents.length > 0, "au moins un connecteur doit être listé");
    for (const a of body.agents) {
      assert.ok(typeof a.id === "string" && a.id.length > 0);
      assert.equal(typeof a.ok, "boolean");
      assert.ok(typeof a.latencyMs === "number" && a.latencyMs >= 0);
    }
  });

  it("réutilise le cache agrégé lors d'une seconde lecture immédiate", async () => {
    const session = createAuthSession(SESSION_TTL);
    const headers = { cookie: `${SESSION_COOKIE}=${session.id}` };
    const first = await app.inject({ method: "GET", url: "/api/health/agents", headers });
    const second = await app.inject({ method: "GET", url: "/api/health/agents", headers });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(second.statusCode, 200, second.body);
    assert.deepEqual(second.json(), first.json());
  });

  it("teste le connecteur mock par le vrai endpoint sans fournisseur", async () => {
    const session = createAuthSession(SESSION_TTL);
    const response = await app.inject({
      method: "POST",
      url: "/api/connectors/mock/health",
      headers: { cookie: `${SESSION_COOKIE}=${session.id}` },
    });
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json();
    assert.equal(body.id, "mock");
    assert.equal(body.health.inference_tested, true);
    assert.equal(body.health.ok, false, "le mock bavard ne doit pas imiter le témoin exact");
  });

  it("teste tout le registre avec des préflights fermés et zéro inférence", async () => {
    const connectors = listConnectors();
    const originals = connectors.map((connector) => connector.healthCheck);
    try {
      for (const connector of connectors) {
        connector.healthCheck = async () => ({ ok: false, detail: "préflight fixture fermé" });
      }
      const session = createAuthSession(SESSION_TTL);
      const response = await app.inject({
        method: "POST",
        url: "/api/connectors/test",
        headers: { cookie: `${SESSION_COOKIE}=${session.id}` },
      });
      assert.equal(response.statusCode, 200, response.body);
      const body = response.json();
      assert.ok(Array.isArray(body.connectors));
      assert.equal(body.connectors.some((connector: { id: string }) => connector.id === "mock"), false);
      assert.ok(body.connectors.every((connector: { health?: { inference_tested?: boolean } }) =>
        connector.health?.inference_tested === false));
    } finally {
      connectors.forEach((connector, index) => { connector.healthCheck = originals[index]!; });
    }
    assert.ok(getConnector("mock"));
  });
});
