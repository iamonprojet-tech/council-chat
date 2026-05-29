// P1 v1 — Tests inject de la route /api/agentic/run (gating + validation).
// Network-free : flag OFF → 403, goal manquant → 400, pas de clé → 503.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-route-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
// B2 — le driver défaut est désormais le CLI/Max (jamais null). Pour tester
// déterministe la branche "driver indisponible → 503" SANS spawn le vrai CLI,
// on force le mode openrouter ET on retire la clé → resolveDriver() renvoie null.
process.env.BOBY_AGENTIC_DRIVER = "openrouter";
delete process.env.OPENROUTER_API_KEY;

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { setSetting, createAuthSession } = await import("../db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9971 });
  app = built.app;
  await app.ready();
  const s = createAuthSession(SESSION_TTL);
  cookie = `${SESSION_COOKIE}=${s.id}`;
});

after(async () => {
  await app.close();
});

function post(payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/api/agentic/run",
    headers: { cookie, "content-type": "application/json" },
    payload,
  });
}

describe("POST /api/agentic/run", () => {
  it("400 si goal manquant", async () => {
    const res = await post({});
    assert.equal(res.statusCode, 400);
  });

  it("403 si la boucle est désactivée (flag OFF, pas de test_mode)", async () => {
    setSetting("agentic.loop.enabled", "false");
    const res = await post({ goal: "fais un truc" });
    assert.equal(res.statusCode, 403);
    assert.match(res.json().error, /désactivée|test_mode/);
  });

  it("503 en test_mode si aucune clé OpenRouter (driver indisponible)", async () => {
    const res = await post({ goal: "fais un truc", test_mode: true });
    assert.equal(res.statusCode, 503);
    assert.match(res.json().error, /OPENROUTER_API_KEY/);
  });
});
