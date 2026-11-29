// Régression : la rotation du jeton maître annonçait « ancien jeton révoqué »
// mais laissait vivantes toutes les sessions ouvertes avec lui, et le
// glissement de 12 h les prolongeait sans aucune limite.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-rotation-sessions-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
// Coffre isolé : keychain.ts refuse le coffre réel hors production (fail-closed).
process.env.BOBY_KEYCHAIN_FILE = join(TMP, "secrets.json");
process.env.NODE_ENV = "test";

const mod = await import("./app.ts");
const auth = await import("./auth.ts");
const db = await import("./db.ts");

const { SESSION_COOKIE, SESSION_TTL } = mod;
let app: Awaited<ReturnType<typeof mod.buildApp>>["app"];

before(async () => {
  auth.ensureAuthToken();
  app = (await mod.buildApp({ port: 0 })).app;
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

const whoami = async (sid: string): Promise<boolean> =>
  ((await app.inject({ method: "GET", url: "/api/auth/whoami", headers: { cookie: `${SESSION_COOKIE}=${sid}` } })).json() as { authenticated: boolean }).authenticated;

it("la rotation ferme les autres sessions et garde celle qui rotate", async () => {
  const autre = db.createAuthSession(SESSION_TTL).id;
  const courante = db.createAuthSession(SESSION_TTL).id;
  const r = await app.inject({ method: "POST", url: "/api/auth/rotate", headers: { cookie: `${SESSION_COOKIE}=${courante}` } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(await whoami(autre), false, "une session ouverte avec l'ancien jeton doit tomber");
  assert.equal(await whoami(courante), true, "la session qui rotate doit rester ouverte");
});

it("une session ne dépasse pas sa durée de vie maximale malgré le glissement", () => {
  const s = db.createAuthSession(SESSION_TTL);
  const naissance = Date.now() - (db.AUTH_SESSION_MAX_AGE_SECONDS - 60) * 1000;
  db.db.prepare("UPDATE auth_sessions SET created_at = ? WHERE id = ?").run(new Date(naissance).toISOString(), s.id);
  const glissee = db.getAuthSession(s.id, SESSION_TTL);
  assert.ok(glissee, "encore valide une minute avant le plafond");
  assert.ok(Date.parse(glissee.expires_at) <= naissance + db.AUTH_SESSION_MAX_AGE_SECONDS * 1000, "le glissement ne doit pas dépasser le plafond");

  db.db.prepare("UPDATE auth_sessions SET created_at = ? WHERE id = ?").run(new Date(naissance - 120_000).toISOString(), s.id);
  assert.equal(db.getAuthSession(s.id, SESSION_TTL), null, "plafond dépassé : session refusée");
});
