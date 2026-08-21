// app.ts — gardes non couverts par les suites d'injection existantes :
//   * refus de `labIsolated` en NODE_ENV=production (fail-closed du labo E2E) ;
//   * POST /api/workorder sans champ `projectPath` du tout (et pas seulement
//     avec une chaîne vide) ;
//   * POST /api/workorder qui atteint réellement `generateWorkOrder` ;
//   * DELETE /api/settings/allowed-root : corps absent, chemin non absolu, et
//     racine allowlistée devenue illisible pendant le balayage.
//
// Tout passe par `app.inject()` : aucun socket, aucun réseau.

import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-app-l4-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
delete process.env.EXECUTOR_ALLOWED_ROOTS;

const PROJECT = join(TMP, "projet");
const GONE = join(TMP, "racine-disparue");
mkdirSync(PROJECT, { recursive: true });

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("./app.ts");
const { createAuthSession, createConversation, setSetting } = await import("./db.ts");
const { allowedRoots } = await import("./executor.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9974 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe("buildApp — laboratoire E2E fail-closed", () => {
  it("refuse labIsolated en NODE_ENV=production", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await assert.rejects(
        () => buildApp({ port: 9975, labIsolated: true }),
        /labIsolated interdit en NODE_ENV=production/,
      );
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });
});

describe("POST /api/workorder", () => {
  it("traite l'absence totale de projectPath comme une cible vide", async () => {
    const conv = createConversation("wo-absent-path", "direct", null);
    const res = await app.inject({
      method: "POST",
      url: "/api/workorder",
      headers: { cookie, "content-type": "application/json" },
      payload: { conversationId: conv.id },
    });
    const body = res.json() as { ok: boolean; errors?: string[] };
    assert.equal(body.ok, false);
    assert.match((body.errors ?? []).join(" "), /Dossier projet cible requis/i);
  });

  it("transmet la cible validée à la génération (connecteur inconnu = refus net)", async () => {
    setSetting("executor_allowed_roots", PROJECT);
    const conv = createConversation("wo-generate", "direct", null);
    const res = await app.inject({
      method: "POST",
      url: "/api/workorder",
      headers: { cookie, "content-type": "application/json" },
      payload: {
        conversationId: conv.id,
        projectPath: `${PROJECT}  `,
        connectorId: "connecteur-inexistant",
      },
    });
    const body = res.json() as { ok: boolean; errors?: string[] };
    // La cible a franchi existsSync + isPathAllowed (donc elle a bien été
    // trimée avant validation) et l'échec vient du connecteur, pas du chemin.
    assert.equal(body.ok, false);
    assert.deepEqual(body.errors, ["Connecteur connecteur-inexistant introuvable"]);
  });
});

describe("DELETE /api/settings/allowed-root", () => {
  it("refuse une requête sans corps", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: "/api/settings/allowed-root",
      headers: { cookie },
    });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.json(), { error: "path requis" });
  });

  it("refuse un chemin non absolu ou porteur d'un octet nul", async () => {
    setSetting("executor_allowed_roots", PROJECT);
    for (const path of ["projet-relatif", "/tmp/avec\0nul"]) {
      const res = await app.inject({
        method: "DELETE",
        url: "/api/settings/allowed-root",
        headers: { cookie, "content-type": "application/json" },
        payload: { path },
      });
      assert.equal(res.statusCode, 400, `refus attendu pour ${JSON.stringify(path)}`);
      assert.deepEqual(res.json(), { ok: false, error: "path absolu valide requis" });
    }
    assert.deepEqual(allowedRoots(), [PROJECT], "aucune racine ne doit avoir bougé");
  });

  it("ignore une racine allowlistée devenue illisible au lieu d'échouer", async () => {
    // La seule racine enregistrée n'existe plus : sa canonicalisation lève.
    // Le balayage doit la traiter comme « pas la cible », pas planter en 500.
    setSetting("executor_allowed_roots", GONE);
    const res = await app.inject({
      method: "DELETE",
      url: "/api/settings/allowed-root",
      headers: { cookie, "content-type": "application/json" },
      payload: { path: PROJECT },
    });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { ok: false, error: "Dossier autorisé introuvable." });
    assert.deepEqual(allowedRoots(), [GONE], "la racine intacte n'est pas supprimée");
  });
});
