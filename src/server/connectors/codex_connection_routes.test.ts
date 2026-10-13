import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { CodexConnection } from "./codex_connection.ts";

const root = mkdtempSync(join(tmpdir(), "boby-connection-routes-"));
process.env.BOBY_DB_PATH = join(root, "db.sqlite");
process.env.BOBY_DATA_ROOT = root;
process.env.BOBY_LOG_DIR = join(root, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(root, "audit.jsonl");
const { codexConnectionGeneration, advanceCodexAuthEpoch } = await import("./codex_auth_epoch.ts");
const { registerCodexConnectionRoutes } = await import("./codex_connection_routes.ts");
const { buildApp } = await import("../app.ts");
const { createAuthSession, revokeAuthSession } = await import("../db.ts");

test("vraies routes privées : session, origine et chemin encodé sans lancer de CLI", async () => {
  const status = mock.method(CodexConnection.prototype, "status", async () => ({ account: null, phase: "idle" as const }));
  const start = mock.method(CodexConnection.prototype, "start", async () => ({ account: null, phase: "pending" as const }));
  const cancel = mock.method(CodexConnection.prototype, "cancel", async () => ({ account: null, phase: "cancelled" as const }));
  const { app } = await buildApp({ port: 8898, labIsolated: true });
  const session = createAuthSession(3600);
  try {
    for (const [method, suffix] of [["GET", ""], ["POST", "/start"], ["POST", "/cancel"]] as const) {
      for (const prefix of ["/api", "/%61pi"]) {
        const url = `${prefix}/connectors/codex/connection${suffix}`;
        assert.equal((await app.inject({ method, url })).statusCode, 401);
        assert.equal((await app.inject({ method, url, cookies: { hermes_session: session.id }, headers: { origin: "https://evil.example.test" } })).statusCode, 403);
        const good = await app.inject({ method, url, cookies: { hermes_session: session.id }, headers: { origin: "http://127.0.0.1:8898" } });
        assert.equal(good.statusCode, 200);
        assert.equal(good.headers["cache-control"], "no-store");
        assert.equal(good.json().ok, true);
        assert.equal(good.json().machine, "Serveur Boby");
        assert.equal(good.json().connection_generation, codexConnectionGeneration());
      }
    }
    assert.equal(status.mock.callCount(), 2);
    assert.equal(start.mock.callCount(), 2);
    assert.equal(cancel.mock.callCount(), 2);
    for (const payload of [null, [], "bad", { reconnect: "true" }, { command: "untrusted" }]) {
      assert.equal((await app.inject({ method: "POST", url: "/api/connectors/codex/connection/start", cookies: { hermes_session: session.id }, payload: JSON.stringify(payload), headers: { "content-type": "application/json" } })).statusCode, 400);
    }
    await app.inject({ method: "POST", url: "/api/connectors/codex/connection/start", cookies: { hermes_session: session.id }, payload: { reconnect: true } });
    assert.equal(start.mock.calls.at(-1)?.arguments[1], true);
    revokeAuthSession(session.id);
    assert.equal((await app.inject({ method: "POST", url: "/api/connectors/codex/connection/start", cookies: { hermes_session: session.id } })).statusCode, 401);
  } finally { await app.close(); mock.restoreAll(); }
});

test("défense locale et erreur fournisseur projetée sans secret", async () => {
  const connection = new CodexConnection(() => {});
  mock.method(connection, "status", async () => { throw new Error("secret-canary"); });
  const app = Fastify();
  await app.register(cookie);
  registerCodexConnectionRoutes(app, connection);
  const session = createAuthSession(3600);
  try {
    const url = "/api/connectors/codex/connection";
    assert.equal((await app.inject({ url })).statusCode, 401);
    assert.equal((await app.inject({ url, cookies: { hermes_session: "bogus" } })).statusCode, 401);
    const result = await app.inject({ url, cookies: { hermes_session: session.id } });
    assert.equal(result.statusCode, 503);
    assert.equal(result.body.includes("secret-canary"), false);
  } finally { await app.close(); mock.restoreAll(); }
});

test("une session révoquée pendant la réponse du CLI ne reçoit jamais le code temporaire", async () => {
  const connection = new CodexConnection(() => {});
  const session = createAuthSession(3600);
  mock.method(connection, "start", async () => {
    revokeAuthSession(session.id);
    return { account: null, phase: "pending" as const, userCode: "PRIVATE-CODE" };
  });
  const cancel = mock.method(connection, "cancel", async () => ({ account: null, phase: "cancelled" as const }));
  const app = Fastify();
  await app.register(cookie);
  registerCodexConnectionRoutes(app, connection);
  try {
    const result = await app.inject({ method: "POST", url: "/api/connectors/codex/connection/start", cookies: { hermes_session: session.id } });
    assert.equal(result.statusCode, 401);
    assert.equal(result.body.includes("PRIVATE-CODE"), false);
    assert.equal(cancel.mock.callCount(), 1);
  } finally { await app.close(); mock.restoreAll(); }
});

test("le gestionnaire par défaut utilise le CLI configuré et reconnaît sa session initiatrice", async () => {
  const cli = join(root, "codex-default-fixture");
  writeFileSync(cli, `#!${process.execPath}
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const x=JSON.parse(line); if(x.method==='initialized')return;
  const result=x.method==='account/read'?{account:null}:x.method==='account/login/start'
    ?{type:'chatgptDeviceCode',loginId:'default-login',verificationUrl:'https://auth.openai.com/codex/device',userCode:'ABCD-1234'}:{};
  process.stdout.write(JSON.stringify({id:x.id,result})+'\\n');
  if(x.method==='account/login/start')process.stdout.write(JSON.stringify({method:'account/login/completed',params:{loginId:'default-login',success:false}})+'\\n');
});
`, { mode: 0o700 });
  const previous = process.env.CODEX_CLI;
  process.env.CODEX_CLI = cli;
  const app = Fastify();
  await app.register(cookie);
  registerCodexConnectionRoutes(app);
  const session = createAuthSession(3600);
  const cookies = { hermes_session: session.id };
  const url = "/api/connectors/codex/connection";
  try {
    const start = await app.inject({ method: "POST", url: `${url}/start`, cookies });
    assert.equal(start.statusCode, 200);
    let status = start.json();
    for (let attempt = 0; status.phase === "pending" && attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 20));
      status = (await app.inject({ url, cookies })).json();
    }
    assert.equal(status.phase, "failed");
    assert.equal(status.userCode, undefined);
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.CODEX_CLI; else process.env.CODEX_CLI = previous;
  }
});


test("génération opaque : stable à la lecture, nouvelle après cérémonie ou changement extérieur", async () => {
  const oldHome = process.env.CODEX_HOME;
  const fakeHome = mkdtempSync(join(tmpdir(), "boby-generation-fixture-"));
  process.env.CODEX_HOME = fakeHome;
  const connection = new CodexConnection(() => {});
  mock.method(connection, "status", async () => ({ account: { type: "chatgpt" as const, email: "same@example.test" }, phase: "connected" as const }));
  const app = Fastify(); await app.register(cookie); registerCodexConnectionRoutes(app, connection);
  const session = createAuthSession(3600);
  const read = async () => (await app.inject({ url: "/api/connectors/codex/connection", cookies: { hermes_session: session.id } })).json();
  try {
    const first = await read();
    assert.match(first.connection_generation, /^[a-f0-9-]{36}$/);
    assert.equal((await read()).connection_generation, first.connection_generation);
    advanceCodexAuthEpoch();
    const second = await read();
    assert.deepEqual(second.account, first.account);
    assert.notEqual(second.connection_generation, first.connection_generation);
    writeFileSync(join(fakeHome, "auth.json"), "synthetic authentication metadata fixture");
    const third = await read();
    assert.notEqual(third.connection_generation, second.connection_generation);
    assert.equal((await read()).connection_generation, third.connection_generation);
    assert.ok(!JSON.stringify(third).includes(fakeHome));
  } finally {
    await app.close(); mock.restoreAll();
    if (oldHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldHome;
  }
});
