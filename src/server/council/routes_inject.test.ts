// P2 v1 — Test inject de la route advisory /api/council/route.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-council-route-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession } = await import("../db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9972 });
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
    url: "/api/council/route",
    headers: { cookie, "content-type": "application/json" },
    payload,
  });
}

describe("POST /api/council/route", () => {
  it("400 si text manquant", async () => {
    assert.equal((await post({})).statusCode, 400);
  });
  it("200 + suggère un mode pour une demande de plan", async () => {
    const res = await post({ text: "Conçois un plan pour le projet" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.mode, "boss");
    assert.ok(typeof body.reason === "string");
  });
});
