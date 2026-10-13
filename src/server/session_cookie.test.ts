// Régression login : setCookie et clearCookie DOIVENT partager Secure /
// SameSite / HttpOnly / path. Sinon le navigateur ignore le clear → cookie
// fantôme → login qui « ne marche plus » après un logout incomplet.
//
// Deux niveaux :
// 1. Source : le couple d'opts est un helper unique (garde-fou anti-re-séparation).
// 2. Inject : les headers Set-Cookie login/logout portent les mêmes attributs.

import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

const APP_TS = resolve(import.meta.dirname, "app.ts");

describe("cookie session — set et clear partagent les attributs (source)", () => {
  const src = readFileSync(APP_TS, "utf8");

  it("expose un helper sessionCookieBaseOpts unique", () => {
    assert.match(src, /function sessionCookieSecure\s*\(/);
    assert.match(src, /function sessionCookieBaseOpts\s*\(/);
    assert.match(src, /sameSite:\s*["']strict["']/);
    assert.match(src, /httpOnly:\s*true/);
    assert.match(src, /secure:\s*sessionCookieSecure\(\)/);
  });

  it("login setCookie utilise sessionCookieBaseOpts()", () => {
    assert.match(
      src,
      /setCookie\(\s*SESSION_COOKIE[\s\S]{0,160}sessionCookieBaseOpts\(\)/,
    );
  });

  it("logout clearCookie utilise le même sessionCookieBaseOpts()", () => {
    assert.match(
      src,
      /clearCookie\(\s*SESSION_COOKIE\s*,\s*sessionCookieBaseOpts\(\)\s*\)/,
    );
    // Garde-fou : plus de clearCookie minimal { path: "/" } seul.
    assert.doesNotMatch(
      src,
      /clearCookie\(\s*SESSION_COOKIE\s*,\s*\{\s*path:\s*["']\/["']\s*\}\s*\)/,
    );
  });

  it("logout est dans PUBLIC_PATHS (clear même si session déjà morte)", () => {
    assert.match(
      src,
      /PUBLIC_PATHS\s*=\s*new Set\(\[[\s\S]*?["']\/api\/auth\/logout["']/,
    );
  });
});

describe("cookie session — inject login/logout", () => {
  const TMP = mkdtempSync(join(tmpdir(), "boby-session-cookie-"));
  process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
  // Coffre jetable : sous NODE_ENV=test, keychain.ts exige BOBY_KEYCHAIN_FILE
  // (coffre réel interdit) — sans lui, ensureAuthToken() lève et le login est 401.
  process.env.BOBY_KEYCHAIN_FILE = join(TMP, "keychain.json");
  // HTTP local : Secure=false pour que le navigateur (et inject) accepte le cookie.
  process.env.COUNCIL_COOKIE_SECURE = "false";
  process.env.NODE_ENV = "test";

  let app: Awaited<ReturnType<typeof import("./app.ts").buildApp>>["app"];
  let SESSION_COOKIE: string;
  let sessionCookieBaseOpts: () => {
    httpOnly: true;
    sameSite: "strict";
    path: "/";
    secure: boolean;
  };
  let token: string;

  before(async () => {
    const mod = await import("./app.ts");
    const auth = await import("./auth.ts");
    SESSION_COOKIE = mod.SESSION_COOKIE;
    sessionCookieBaseOpts = mod.sessionCookieBaseOpts;
    token = auth.ensureAuthToken().token;
    const built = await mod.buildApp({ port: 0 });
    app = built.app;
    await app.ready();
  });

  after(async () => {
    await app.close();
    rmSync(TMP, { recursive: true, force: true });
  });

  function cookieAttrs(setCookie: string | string[] | undefined): string {
    if (!setCookie) return "";
    return Array.isArray(setCookie) ? setCookie.join("\n") : setCookie;
  }

  it("login pose hermes_session avec les attributs du helper", async () => {
    const opts = sessionCookieBaseOpts();
    assert.equal(opts.secure, false, "fixture COUNCIL_COOKIE_SECURE=false");
    const r = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { token },
    });
    assert.equal(r.statusCode, 200, r.body);
    const sc = cookieAttrs(r.headers["set-cookie"]);
    assert.match(sc, new RegExp(`${SESSION_COOKIE}=`));
    assert.match(sc, /HttpOnly/i);
    assert.match(sc, /SameSite=Strict/i);
    assert.match(sc, /Path=\//i);
    // Secure absent quand flag=false (sinon le cookie est rejeté en HTTP).
    assert.doesNotMatch(sc, /;\s*Secure/i);
  });

  it("logout clearCookie reprend Secure/SameSite/HttpOnly/path (pas path seul)", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { token },
    });
    assert.equal(login.statusCode, 200);
    const loginSc = cookieAttrs(login.headers["set-cookie"]);
    const sid = loginSc.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))?.[1];
    assert.ok(sid, "session id présent après login");

    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: `${SESSION_COOKIE}=${sid}` },
    });
    assert.equal(logout.statusCode, 200);
    const sc = cookieAttrs(logout.headers["set-cookie"]);
    assert.match(sc, new RegExp(`${SESSION_COOKIE}=`));
    assert.match(sc, /HttpOnly/i);
    assert.match(sc, /SameSite=Strict/i);
    assert.match(sc, /Path=\//i);
    // Même règle Secure que le set (false ici) — mismatch = clear ignoré navigateur.
    assert.doesNotMatch(sc, /;\s*Secure/i);
  });

  it("whoami voit la session après login, plus après logout", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { token },
    });
    const sid = cookieAttrs(login.headers["set-cookie"]).match(
      new RegExp(`${SESSION_COOKIE}=([^;]+)`),
    )?.[1];
    assert.ok(sid);

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/whoami",
      headers: { cookie: `${SESSION_COOKIE}=${sid}` },
    });
    assert.equal(me.statusCode, 200);
    assert.equal((me.json() as { authenticated: boolean }).authenticated, true);

    await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: `${SESSION_COOKIE}=${sid}` },
    });
    const me2 = await app.inject({
      method: "GET",
      url: "/api/auth/whoami",
      headers: { cookie: `${SESSION_COOKIE}=${sid}` },
    });
    assert.equal((me2.json() as { authenticated: boolean }).authenticated, false);
  });

  it("logout reste public : cookie fantôme (session morte) est quand même clear", async () => {
    // Session id inventé = cookie fantôme. Sans logout public → 401 avant clear.
    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: `${SESSION_COOKIE}=00000000-0000-4000-8000-000000000000` },
    });
    assert.equal(logout.statusCode, 200, logout.body);
    const sc = cookieAttrs(logout.headers["set-cookie"]);
    assert.match(sc, new RegExp(`${SESSION_COOKIE}=`));
    assert.match(sc, /HttpOnly/i);
    assert.match(sc, /SameSite=Strict/i);
    assert.match(sc, /Path=\//i);
  });
});
