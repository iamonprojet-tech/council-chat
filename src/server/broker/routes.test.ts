// Spec 025 PR 8a : routes humaines d'approbation (T-API-1, 2, 4, 6), T-GATE-1, contexte `chat` construit par le serveur pour
// `/api/tools/invoke` et `/api/mcp/gateway/call` (§5.2), notification d'une nouvelle proposition (§7.4). Application réelle
// (`buildApp`), faux GitHub en lecture ; aucun appel ni jeton réel.
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";

const tmp = mkdtempSync(join(tmpdir(), "boby-broker-routes-"));
Object.assign(process.env, { BOBY_KEYCHAIN_FILE: join(tmp, "vault.json"), BOBY_DB_PATH: join(tmp, "t.sqlite"), BOBY_LOG_DIR: join(tmp, "logs") });
const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("../app.ts");
const { ensureAuthToken } = await import("../auth.ts");
const { createAuthSession, createConversation, db, insertPushSubscription, setSetting } = await import("../db.ts");
const { setServerStateForConv } = await import("../mcp/gateway/gateway.ts");
const { setInstallStatus } = await import("../mcp/gateway/tools_registry.ts");
const push = await import("../push/triggers.ts");

const PORT = 9971, ORIGIN = `http://localhost:${PORT}`;
const { app } = await buildApp({ port: PORT });
await app.ready();
after(() => app.close());
const login = async () => String((await app.inject({ method: "POST", url: "/api/auth/login", payload: { token: ensureAuthToken().token } }))
  .headers["set-cookie"]).split(";")[0]; // session née de la connexion interactive
const cookie = await login(), scripted = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`; // session de script ou de test
const [conv, conv2] = [createConversation("c", "direct", null).id, createConversation("c2", "direct", null).id];
const call = (method: "GET" | "POST", url: string, payload?: object, headers: Record<string, string> = { cookie, origin: ORIGIN }) =>
  app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const routes = (id: string) => [["GET", "/api/broker/effects"], ["GET", `/api/broker/effects/${id}`],
  ...["decision", "edit", "revoke"].map((a) => ["POST", `/api/broker/effects/${id}/${a}`])] as Array<["GET" | "POST", string]>;
const field = (id: string, column: string) => (db.prepare(`SELECT ${column} AS v FROM broker_effects WHERE id = ?`).get(id) as { v: any }).v;
const sent: unknown[] = [];
let head = "a".repeat(40);
const args = (body: string) => ({ repo: "o/r", pr_number: 221, body });
const propose = async (body: string, conversation_id = conv) => (await call("POST", "/api/tools/invoke",
  { tool_id: "broker.propose_pr_comment", conversation_id, args: args(body) })).json().data as { effect_id: string; status: string };
const status = (conversationId: string, extra: object) => call("POST", "/api/mcp/gateway/call",
  { server: "broker", tool: "broker.effect_status", conversationId, args: extra });
const open = async (id: string) => (await call("GET", `/api/broker/effects/${id}`)).json() as { effect: Record<string, any>; csrf: string };

it("T-GATE-1 : gate OFF → routes 404 avec une session, module du courtier non chargé (aucune table)", async () => {
  for (const [method, url] of routes("eff_x")) assert.equal((await call(method, url, {})).statusCode, 404);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'broker%'").get() as { n: number }).n, 0);
});

it("contexte chat du serveur par /api/tools/invoke et /api/mcp/gateway/call, jamais lu des arguments ; notification sans le texte", async () => {
  for (const key of ["broker.enabled", "broker.kind.github.pr_comment.enabled"]) setSetting(key, "1");
  const b = await import("./broker.ts");
  b._setBrokerDepsForTest({ masterKey: () => Buffer.alloc(32, 7),
    account: () => ({ provider: "github", github_user_id: 42, login: "sami", credential_id: "cred_w", credential_version: 1 }),
    read: { get: async (path) => ({ status: 200, headers: {}, body: path === "/repos/o/r" ? { id: 9, full_name: "o/r", visibility: "private" }
      : { node_id: "PR_n1", number: 221, state: "open", locked: false, merged: false, head: { sha: head }, base: { ref: "main" } } } as never) } });
  (await import("./epochs.ts")).ensureInstanceId();
  for (const tool of ["broker.propose_pr_comment", "broker.effect_status"]) setInstallStatus(tool, "ready");
  for (const c of [conv, conv2]) setServerStateForConv(c, "broker", { enabled: true, grantedScopes: [] });
  insertPushSubscription({ endpoint: "https://push.example.test/a", p256dh: "p", auth: "a" });
  push._setSenderForTest((p) => sent.push(p));
  const r = await call("POST", "/api/tools/invoke", { tool_id: "broker.propose_pr_comment", conversation_id: conv, args: args("Le lint échoue.") });
  const { effect_id } = r.json().data;
  assert.deepEqual([r.statusCode, Object.keys(r.json().data).sort()], [200, ["effect_id", "message", "status"]]); // ni aperçu ni cible
  assert.deepEqual(JSON.parse(field(effect_id, "origin_json")), { kind: "chat", user_id: "bibi", conversation_id: conv, guard_level: "healthy" });
  assert.deepEqual(sent, [{ title: "À valider", body: "Une action proposée attend votre accord.", url: `/?effect=${effect_id}`, tag: `effect-${effect_id}` }]);
  const forged = await call("POST", "/api/mcp/gateway/call", { server: "broker", tool: "broker.propose_pr_comment", conversationId: conv,
    args: { ...args("Forgé"), origin: { kind: "bot", user_id: "bibi", bot_id: "b", run_id: "r", simulation: false, guard_level: "healthy" } } });
  assert.equal(forged.json().error, "proposition_refusee"); // charge stricte : l'origine glissée n'est jamais adoptée
  assert.deepEqual((await status(conv, { effect_id, conversation_id: conv2, user_id: "autre" })).json().data, { status: "proposee", status_reason: null });
  assert.equal((await status(conv2, { effect_id, conversation_id: conv })).json().error, "introuvable");
  setInstallStatus("github_read.pr_view", "ready"); // lecture : le contexte passe, client de lecture non branché (`bootBroker`)
  setServerStateForConv(conv, "github_read", { enabled: true, grantedScopes: ["gh:read"] });
  assert.equal((await call("POST", "/api/tools/invoke", { tool_id: "github_read.pr_view", conversation_id: conv,
    args: { repo: "o/r", pr_number: 221 } })).json().error, "lecture_indisponible");
});

it("T-API-1, 4 et 6 : sans session → 401, session de script → 403 ; décision sans Origin, d'une Origin étrangère ou sans CSRF lié à la session → 403", async () => {
  const { effect_id } = await propose("Approbation protégée");
  for (const [method, url] of routes(effect_id)) {
    assert.equal((await call(method, url, {}, { origin: ORIGIN })).statusCode, 401);
    const res = await call(method, url, {}, { cookie: scripted, origin: ORIGIN }); // session non née d'une connexion interactive
    assert.deepEqual([res.statusCode, res.json().error], [403, "session"]);
  }
  const list = (await call("GET", "/api/broker/effects")).json();
  assert.deepEqual(list.effects.find((e: { id: string }) => e.id === effect_id)?.quoi, "Commenter la PR #221 du dépôt o/r");
  const { effect, csrf } = await open(effect_id);
  assert.deepEqual([effect.apercu.texte, effect.compte, effect.revalidation, effect.empreinte], ["Approbation protégée", "sami", "conforme",
    `${effect.envelope_hash.slice(0, 4)}-${effect.envelope_hash.slice(4, 8)}`.toUpperCase()]);
  const decision = { decision: "approve", shown_envelope_hash: effect.envelope_hash, render_version: 1 };
  const otherCsrf = (await call("GET", "/api/broker/effects", undefined, { cookie: await login() })).json().csrf;
  for (const [payload, headers, error] of [[{ ...decision, csrf }, { cookie }, "origine"],
    [{ ...decision, csrf }, { cookie, origin: "https://evil.example" }, "Origin non autorisée"],
    [decision, undefined, "csrf"], [{ ...decision, csrf: otherCsrf }, undefined, "csrf"]] as const) {
    const res = await call("POST", `/api/broker/effects/${effect_id}/decision`, payload, headers);
    assert.deepEqual([res.statusCode, res.json().error], [403, error]);
  }
  assert.equal(field(effect_id, "status"), "proposee");
});

it("T-API-2 : empreinte ou version de rendu différente → 409 ; accord conforme sans identifiant d'autorisation ; révocation humaine", async () => {
  const { effect_id } = await propose("À approuver");
  const { effect, csrf } = await open(effect_id);
  const decide = (extra: object) => call("POST", `/api/broker/effects/${effect_id}/decision`,
    { decision: "approve", shown_envelope_hash: effect.envelope_hash, render_version: 1, csrf, ...extra });
  for (const bad of [{ shown_envelope_hash: "0".repeat(64) }, { render_version: 2 }, { shown_envelope_hash: undefined }]) {
    const res = await decide(bad);
    assert.deepEqual([res.statusCode, res.json().error, res.json().message], [409, "conflit", "La proposition a changé, relisez-la."]);
  }
  assert.deepEqual([(await decide({})).json(), (await decide({})).statusCode], [{ ok: true, status: "approuvee" }, 409]);
  assert.equal((await call("POST", `/api/broker/effects/${effect_id}/revoke`, { csrf })).statusCode, 200);
  assert.deepEqual([field(effect_id, "status"), field(effect_id, "status_reason")], ["revoquee", null]);
  assert.equal((db.prepare("SELECT actor FROM audit_events WHERE kind = 'broker.authorization.revoked' ORDER BY rowid DESC").get() as { actor: string }).actor, "user:bibi");
  const rejected = await propose("À refuser");
  const r = await open(rejected.effect_id);
  assert.deepEqual((await call("POST", `/api/broker/effects/${rejected.effect_id}/decision`, { decision: "nimporte", shown_envelope_hash:
    r.effect.envelope_hash, render_version: 1, csrf: r.csrf })).json(), { ok: true, status: "refusee" }); // fail-closed
});

it("modifier le texte, autre utilisateur, enveloppe falsifiée, cible changée à l'ouverture → périmée sans accord possible", async () => {
  const { effect_id } = await propose("Texte initial");
  const { csrf } = await open(effect_id);
  const edit = (body: unknown) => call("POST", `/api/broker/effects/${effect_id}/edit`, { body, csrf });
  assert.deepEqual([(await edit("<b>gras</b>")).statusCode, (await edit(42)).json().error], [422, "proposition_refusee"]);
  const before = sent.length, edited = (await edit("Texte corrigé")).json();
  assert.deepEqual([edited.status, field(effect_id, "status"), field(edited.effect_id, "payload_json"), sent.length],
    ["proposee", "supersedee", JSON.stringify(args("Texte corrigé")), before]); // une édition humaine ne notifie pas
  assert.equal((await call("GET", `/api/broker/effects/${edited.effect_id}`, undefined, { cookie, "x-boby-user": "autre" })).statusCode, 404);
  const forged = await propose("Texte à falsifier");
  db.prepare("UPDATE broker_effects SET payload_json = ? WHERE id = ?").run(JSON.stringify(args("Texte innocent")), forged.effect_id);
  assert.deepEqual([(await open(forged.effect_id)) as unknown, (await call("GET", "/api/broker/effects")).json().effects
    .find((e: { id: string }) => e.id === forged.effect_id).quoi], [{ ok: false, error: "enveloppe" }, null]); // M10 : aucun aperçu
  head = "b".repeat(40); // nouveau commit sur la PR depuis la proposition
  const stale = await open(edited.effect_id);
  assert.deepEqual([stale.effect.status, stale.effect.status_reason, stale.effect.revalidation], ["perimee", "cible_modifiee", "divergence"]);
  const res = await call("POST", `/api/broker/effects/${edited.effect_id}/decision`,
    { decision: "approve", shown_envelope_hash: stale.effect.envelope_hash, render_version: 1, csrf: stale.csrf });
  assert.deepEqual([res.statusCode, field(edited.effect_id, "status")], [409, "perimee"]);
});
