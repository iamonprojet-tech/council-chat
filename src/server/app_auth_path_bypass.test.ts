// Régression : bypass total de l'auth /api/* par encodage pourcent du chemin.
//
// Le hook onRequest gardait sur `req.url` BRUT (`startsWith("/api/")`) alors que
// le routeur Fastify matche sur le chemin DÉCODÉ. `/%61pi/settings` sautait donc
// le hook entier — auth, lockout login et rate-limit — puis était routé vers
// `/api/settings`. Vérifié exploitable depuis les deux ingress publics
// (Cloudflare myboby.org et Tailscale Funnel) le 2026-07-25 : HTTP 200 sans
// session sur /api/settings, /api/conversations, /api/audit.
//
// Le correctif décide sur le chemin décodé (et garde aussi la forme brute).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-path-bypass-")), "test.sqlite");
const { buildApp } = await import("./app.ts");

// Formes encodées qui décodent toutes vers /api/settings.
const ENCODED_VARIANTS = [
  "/%61pi/settings", // a
  "/a%70i/settings", // p
  "/ap%69/settings", // i
  "/%61%70%69/settings", // api
];

test("l'encodage pourcent du préfixe /api ne contourne pas l'authentification", async () => {
  const { app } = await buildApp({ port: 0 });
  await app.ready();
  try {
    // Référence : la forme canonique est bien gardée.
    const canonical = await app.inject({ method: "GET", url: "/api/settings" });
    assert.equal(canonical.statusCode, 401, "/api/settings doit exiger une session");

    for (const url of ENCODED_VARIANTS) {
      const r = await app.inject({ method: "GET", url });
      assert.equal(
        r.statusCode,
        401,
        `${url} doit renvoyer 401 (bypass auth si 200)`,
      );
    }

    // Les routes mutantes ne doivent pas non plus être atteignables.
    const mutating = await app.inject({
      method: "POST",
      url: "/%61pi/auth/rotate",
      payload: {},
    });
    assert.equal(mutating.statusCode, 401, "POST /%61pi/auth/rotate doit être refusé");

    // Un chemin dont la séquence % est malformée est refusé (fail-closed) et ne
    // doit en aucun cas atteindre un handler.
    const malformed = await app.inject({ method: "GET", url: "/%zz/api/settings" });
    assert.ok(
      malformed.statusCode === 400 || malformed.statusCode === 401 || malformed.statusCode === 404,
      `chemin malformé : 400/401/404 attendu, reçu ${malformed.statusCode}`,
    );

    // Non-régression : les routes publiques restent publiques sous leur forme
    // canonique, et l'UI statique n'est pas gardée.
    const health = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(health.statusCode, 200, "/api/health doit rester public");
  } finally {
    await app.close();
  }
});
