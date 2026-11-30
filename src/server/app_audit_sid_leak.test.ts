// Régression : le `sid` EST la valeur du cookie de session. L'écrire tel quel
// dans `audit_events` publie un secret d'authentification dans une table
// append-only (triggers no-update/no-delete, db.ts) que `/api/audit` rediffuse
// — sur un service exposé sur Internet. Mesuré sur la base de production le
// 2026-08-21 : 697 lignes de forme sid, dont 40 correspondant à des sessions
// encore stockées.
//
// Le test parcourt TOUTE la table après les parcours qui journalisent un sid
// (login, logout, rotation, révocation, rate-limit) et vérifie qu'aucune ligne
// — colonne `actor` comme charge utile — ne contient la valeur du cookie.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { ptyDisponible } from "./test_helpers/pty_disponible.ts";

const TMP = mkdtempSync(join(tmpdir(), "boby-audit-sid-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
// Coffre isolé : keychain.ts refuse le coffre réel hors production (fail-closed).
process.env.BOBY_KEYCHAIN_FILE = join(TMP, "secrets.json");
process.env.COUNCIL_COOKIE_SECURE = "false";
process.env.NODE_ENV = "test";
// Sans ce drapeau les routes /api/terminal/* ne sont même pas enregistrées :
// le test du terminal passerait à vide, sans jamais atteindre l'écriture d'audit.
process.env.BOBY_TERMINAL_ENABLED = "1";

const mod = await import("./app.ts");
const auth = await import("./auth.ts");
const db = await import("./db.ts");

const { SESSION_COOKIE } = mod;
let app: Awaited<ReturnType<typeof mod.buildApp>>["app"];

before(async () => {
  const built = await mod.buildApp({ port: 0 });
  app = built.app;
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

async function loginSid(): Promise<string> {
  const r = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { token: auth.ensureAuthToken().token },
  });
  assert.equal(r.statusCode, 200, r.body);
  const raw = r.headers["set-cookie"];
  const sc = Array.isArray(raw) ? raw.join("\n") : String(raw ?? "");
  const sid = sc.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))?.[1];
  assert.ok(sid, "session id présent après login");
  return sid;
}

/** Toute la table, colonne actor et charge utile confondues. */
function auditDump(): string {
  return JSON.stringify(db.listAuditEvents(10_000));
}

describe("audit_events — aucun sid en clair", () => {
  it("l'ouverture d'un terminal ne journalise que l'empreinte du sid", ptyDisponible(), async () => {
    const sid = await loginSid();
    const res = await app.inject({
      method: "POST",
      url: "/api/terminal/sessions",
      headers: { cookie: `${SESSION_COOKIE}=${sid}`, "content-type": "application/json" },
      payload: { cwd: TMP },
    });
    assert.equal(res.statusCode, 201, `route terminal non atteinte : ${res.statusCode} ${res.body}`);
    // Le test ne vaut que si l'événement a bien été écrit : sinon il passerait à vide.
    assert.match(auditDump(), /terminal\.session\.open/, "aucun événement terminal écrit");
    assert.equal(auditDump().includes(sid), false, "le cookie part dans actor via createTerminalSession");
    const empreinte = createHash("sha256").update(sid).digest("hex").slice(0, 16);
    assert.equal(auditDump().includes(empreinte), true, "l'empreinte doit rester présente");
  });

  it("le panneau des sessions expose l'empreinte, seul lien restant avec l'audit", async () => {
    const sid = await loginSid();
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/sessions",
      headers: { cookie: `${SESSION_COOKIE}=${sid}` },
    });
    assert.equal(res.statusCode, 200, res.body);
    const empreinte = createHash("sha256").update(sid).digest("hex").slice(0, 16);
    const moi = (res.json() as { sessions: { auditRef?: string; isCurrent: boolean }[] }).sessions
      .find((x) => x.isCurrent);
    assert.equal(moi?.auditRef, empreinte, "sans auditRef, une ligne d'audit n'est plus rattachable à une session");
  });

  it("logout ne journalise que l'empreinte du sid", async () => {
    const sid = await loginSid();
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: `${SESSION_COOKIE}=${sid}` },
    });
    assert.equal(r.statusCode, 200);
    const dump = auditDump();
    assert.equal(dump.includes(sid), false, "le cookie de session est écrit en clair dans audit_events");
    const empreinte = createHash("sha256").update(sid).digest("hex").slice(0, 16);
    assert.equal(dump.includes(empreinte), true, "l'empreinte doit rester présente : sans elle l'audit n'est plus corrélable");
  });

  it("rotation du jeton ne journalise que l'empreinte du sid", async () => {
    const sid = await loginSid();
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/rotate",
      headers: { cookie: `${SESSION_COOKIE}=${sid}` },
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(auditDump().includes(sid), false);
  });

  it("révocation ne journalise en clair ni la session visée ni celle qui révoque", async () => {
    const victime = await loginSid();
    const revoquant = await loginSid();
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/sessions/revoke",
      headers: { cookie: `${SESSION_COOKIE}=${revoquant}`, "content-type": "application/json" },
      payload: { idPrefix: victime.slice(0, 12) },
    });
    assert.equal(r.statusCode, 200, r.body);
    const dump = auditDump();
    assert.equal(dump.includes(victime), false, "sid révoqué en clair (colonne actor)");
    assert.equal(dump.includes(revoquant), false, "sid du révoquant en clair (champ revokedBy)");
  });
});
