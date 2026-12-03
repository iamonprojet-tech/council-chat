// Les adresses des projets confiés exigent une session, comme toutes les adresses /api/ de Boby (garde globale d'app.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-mission-auth-")), "t.sqlite");
const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession } = await import("../db.ts");

test("sans session : 401 sur chaque adresse ; avec session : la liste répond", async () => {
  const { app } = await buildApp({ port: 9983 });
  try {
    for (const [method, url] of [["GET", "/api/missions"], ["POST", "/api/missions"], ["GET", "/api/missions/x"], ["POST", "/api/missions/x/stop"], ["POST", "/api/missions/x/answer"]] as const) {
      const res = await app.inject({ method, url, payload: method === "POST" ? {} : undefined });
      assert.equal(res.statusCode, 401, `${method} ${url} doit exiger une session`);
    }
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    const ok = await app.inject({ method: "GET", url: "/api/missions", headers: { cookie } });
    assert.equal(ok.statusCode, 200);
    assert.ok(Array.isArray(ok.json().missions));
  } finally { await app.close(); }
});
