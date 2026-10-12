// Spec 004 (finding Codex P1) — la dictée a besoin du micro pour l'origine
// servie : `Permissions-Policy` doit porter `microphone=(self)` et garder les
// autres capteurs fermés. Vérifié sur la page réellement servie par Fastify.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-security-headers-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp } = await import("./app.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];

before(async () => {
  const built = await buildApp({ port: 9996 });
  app = built.app;
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe("en-têtes de sécurité", () => {
  it("Permissions-Policy autorise le micro pour self seulement, le reste reste fermé", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    const policy = String(res.headers["permissions-policy"] ?? "");
    assert.match(policy, /microphone=\(self\)/, "la dictée (spec 004) a besoin du micro sur l'origine servie");
    for (const closed of ["camera", "geolocation", "payment", "usb", "accelerometer", "gyroscope", "magnetometer"]) {
      assert.match(policy, new RegExp(`${closed}=\\(\\)`), `${closed} doit rester fermé`);
    }
  });
});
