// Spec 003 — routes de l'interrupteur des notifications métier.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-push-routes-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession } = await import("../db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9982 });
  app = built.app;
  await app.ready();
  const s = createAuthSession(SESSION_TTL);
  cookie = `${SESSION_COOKIE}=${s.id}`;
});
after(async () => {
  await app.close();
});

describe("/api/push/triggers", () => {
  it("GET : ON par défaut", async () => {
    const res = await app.inject({ method: "GET", url: "/api/push/triggers", headers: { cookie } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true, enabled: true });
  });

  it("POST : bascule OFF puis ON, 400 sur corps invalide, 401 sans session", async () => {
    const off = await app.inject({
      method: "POST",
      url: "/api/push/triggers",
      headers: { cookie, "content-type": "application/json" },
      payload: { enabled: false },
    });
    assert.equal(off.statusCode, 200);
    assert.equal(off.json().enabled, false);
    const get = await app.inject({ method: "GET", url: "/api/push/triggers", headers: { cookie } });
    assert.equal(get.json().enabled, false);

    const bad = await app.inject({
      method: "POST",
      url: "/api/push/triggers",
      headers: { cookie, "content-type": "application/json" },
      payload: { enabled: "non" },
    });
    assert.equal(bad.statusCode, 400);

    const on = await app.inject({
      method: "POST",
      url: "/api/push/triggers",
      headers: { cookie, "content-type": "application/json" },
      payload: { enabled: true },
    });
    assert.equal(on.json().enabled, true);

    const anon = await app.inject({ method: "GET", url: "/api/push/triggers" });
    assert.equal(anon.statusCode, 401);
  });
});
