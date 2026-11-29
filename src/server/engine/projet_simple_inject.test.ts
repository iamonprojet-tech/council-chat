// Routes de l'écran « mode Projet simple » : interrupteur, état de livraison, ouverture du dossier.
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-projet-simple-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, listAuditEvents } = await import("../db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie = "";
before(async () => {
  app = (await buildApp({ port: 9998 })).app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});
after(async () => { await app.close(); rmSync(TMP, { recursive: true, force: true }); });

const call = (method: "GET" | "POST", url: string, payload?: unknown, auth = true) =>
  app.inject({ method, url, payload: payload as never, headers: auth ? { cookie } : {} });

test("interrupteur du mode Projet : éteint par défaut, bascule tracée, booléen exigé", async () => {
  assert.equal((await call("GET", "/api/settings")).json().engineEnabled, false);
  assert.equal((await call("POST", "/api/settings/engine", { enabled: "oui" })).statusCode, 400);
  assert.equal((await call("POST", "/api/settings/engine", { enabled: true })).json().engineEnabled, true);
  assert.equal((await call("GET", "/api/settings")).json().engineEnabled, true);
  assert.ok((listAuditEvents(20) as Array<{ kind: string }>).some((e) => e.kind === "engine.enabled_setting"));
  assert.equal((await call("POST", "/api/settings/engine", { enabled: false })).json().engineEnabled, false);
});

test("les nouvelles routes exigent une session et refusent l'inconnu", async () => {
  assert.equal((await call("POST", "/api/settings/engine", { enabled: true }, false)).statusCode, 401);
  assert.equal((await call("GET", "/api/engine/runs/inconnu/delivery", undefined, false)).statusCode, 401);
  assert.equal((await call("GET", "/api/engine/runs/inconnu/delivery")).statusCode, 404);
  assert.equal((await call("POST", "/api/projects/inconnu/reveal", {})).statusCode, 404);
});
