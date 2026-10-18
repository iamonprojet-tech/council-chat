import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test, after, mock } from "node:test";
import WebSocket from "ws";

const root = mkdtempSync(join(tmpdir(), "boby-unified-ws-"));
const log = join(root, "provider.jsonl");
const cli = join(root, "claude-fixture");
mkdirSync(join(root, "home"));
writeFileSync(log, "");
writeFileSync(cli, `#!${process.execPath}
import {appendFileSync} from 'node:fs';
if(process.argv.includes('--version')) { process.stdout.write('fixture 1.0\\n'); process.exit(0); }
let input=''; for await(const chunk of process.stdin) input+=chunk;
const record = event => appendFileSync(${JSON.stringify(log)},JSON.stringify({event,input,args:process.argv.slice(2)})+'\\n');
record('start');
if(input.includes('SLOW_FIXTURE')) await new Promise(resolve=>setTimeout(resolve,10000));
record('complete');
process.stdout.write(JSON.stringify({type:'result',is_error:false,result:'LOCAL_FIXTURE_COMPLETE'})+'\\n');
`, { mode: 0o700 });
Object.assign(process.env, {
  NODE_ENV: "test", HOME: join(root, "home"), CLAUDE_CLI: cli,
  CLAUDE_CLI_MODEL: "fixture-model", BOBY_AGENTIC_DRIVER: "cli",
  BOBY_DATA_ROOT: root, BOBY_DB_PATH: join(root, "test.sqlite"),
  BOBY_KEYCHAIN_FILE: join(root, "keychain.json"), BOBY_LOG_DIR: join(root, "logs"),
  BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
});
const db = await import("../../src/server/db.ts");
const registry = await import("../../src/server/connectors/registry.ts");
const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("../../src/server/app.ts");
for (const key of ["boby_context.enabled", "boby.memory.v2.enabled", "answer.search_grounding.enabled", "agency.enabled"])
  db.setSetting(key, "false");
db.setSetting("agentic.loop.enabled", "true");
for (const c of registry.listConnectors()) registry.setKilled(c.id, c.id !== "claude");
const connector = registry.getConnector("claude")!;
// Ce CLI factice teste le transport et les arrêts, sans implémenter de bac à sable natif.
Object.defineProperty(connector, "supportsAtelier", { value: false });
mock.method(connector, "healthCheck", async () => ({ ok: true, available: true, authenticated: true, detail: "fixture locale" }));
const { app } = await buildApp({ port: 0, labIsolated: true });
await app.listen({ host: "127.0.0.1", port: 0 });
const address = app.server.address();
assert.ok(address && typeof address === "object");
const cookie = `${SESSION_COOKIE}=${db.createAuthSession(SESSION_TTL).id}`;
const origin = `http://127.0.0.1:${address.port}`;
const project = db.createProject("Contexte conservé", null);
after(async () => { await app.close(); mock.restoreAll(); rmSync(root, { recursive: true, force: true }); });
const calls = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
async function waitFor(predicate: () => boolean, detail: () => unknown) {
  const deadline = Date.now() + 7000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, JSON.stringify(detail()));
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
async function connect() {
  const ws = new WebSocket(origin.replace("http", "ws") + "/ws", { headers: { cookie } });
  const events: Array<Record<string, any>> = [];
  ws.on("message", raw => events.push(JSON.parse(raw.toString())));
  await once(ws, "open");
  return { ws, events };
}

for (const mode of ["direct", "group", "debate", "discussion", "agentique"] as const) {
  test(`WebSocket réelle : arrêt ${mode}, propriétaire unique et historique conservé`, async (t) => {
    let companionCalls = 0;
    if (mode === "debate") {
      const companion = registry.getConnector("mock")!;
      registry.setKilled(companion.id, false);
      t.after(() => registry.setKilled(companion.id, true));
      t.mock.method(companion, "sendMessage", async () => { companionCalls++; return { connectorId: companion.id, internal: null }; });
      t.mock.method(companion, "fetchReply", async function* () { yield { delta: "Avis local du second participant" }; });
    }
    const conversation = db.createConversation("Arrêt " + mode, mode, project.id);
    db.insertMessage({ conversation_id: conversation.id, role: "user", author_id: "user", author_name: "Fixture", content: "HISTORY_AMBRE", status: "done" });
    db.insertMessage({ conversation_id: conversation.id, role: "assistant", author_id: "claude", author_name: "Fixture", content: "HISTORY_ASSISTANT_AMBRE", status: "done" });
    const before = calls().length;
    const { ws, events } = await connect();
    try {
      const send = { type: "send", conversationId: conversation.id, mode, text: "SLOW_FIXTURE", participantIds: mode === "debate" ? ["claude", "mock"] : ["claude"], maxRounds: 1 };
      ws.send(JSON.stringify(send));
      await waitFor(() => calls().slice(before).some(row => row.event === "start"), () => events);
      ws.send(JSON.stringify({ ...send, text: "DUPLICATE_MUST_NOT_START" }));
      ws.send(JSON.stringify({ type: "stop", conversationId: conversation.id }));
      await waitFor(() => events.some(event => event.type === "discussion.stopped" && event.conversationId === conversation.id), () => events);
      const observed = calls().slice(before);
      assert.equal(observed.filter(row => row.event === "start").length, 1);
      assert.equal(observed.some(row => row.event === "complete"), false);
      assert.ok(events.some(event => event.type === "error" && event.message.includes("encore actif")));
      if (mode === "direct" || mode === "agentique") { assert.match(observed[0].input, /HISTORY_AMBRE/); assert.match(observed[0].input, /HISTORY_ASSISTANT_AMBRE/); }
      assert.equal(events.some(event => String(event.delta).includes("LOCAL_FIXTURE_COMPLETE")), false);
      if (mode === "debate") {
        assert.equal(companionCalls, 1, "deux participants admis, aucun second tour lancé");
        assert.deepEqual(events.filter(event => event.type === "round.start").map(event => event.round), [1]);
        assert.deepEqual(events.filter(event => event.type === "error").map(event => event.message), ["Un tour est encore actif dans cette conversation."]);
        assert.ok(events.some(event => event.type === "message.done" && event.meta?.user_aborted === true));
      }
    } finally { ws.close(); await once(ws, "close"); }
  });
}

test("WebSocket réelle : le tour terminé libère la conversation pour le suivant", async () => {
  const conversation = db.createConversation("Deux tours", "direct", project.id);
  const { ws, events } = await connect();
  const before = calls().length;
  try {
    for (let i = 1; i <= 2; i++) {
      ws.send(JSON.stringify({ type: "send", conversationId: conversation.id, mode: "direct", text: "Réponse locale " + i, participantIds: ["claude"] }));
      await waitFor(() => events.filter(event => event.type === "turn.complete").length === i, () => events);
    }
    assert.equal(calls().slice(before).filter(row => row.event === "complete").length, 2);
    assert.equal(events.some(event => event.type === "error"), false);
  } finally { ws.close(); await once(ws, "close"); }
});

test("WebSocket réelle : conversation agentique personnelle sans contexte de projet", async () => {
 const conversation = db.createConversation("Personnel", "agentique");
 const {ws,events}=await connect(); const before=calls().length;
 try {
  ws.send(JSON.stringify({type:"send",conversationId:conversation.id,mode:"agentique",text:"Réponse personnelle",participantIds:["claude"]}));
  await waitFor(()=>events.some(event=>event.type==="turn.complete"),()=>events);
  assert.equal(calls().slice(before).filter(row=>row.event==="complete").length,1);
  assert.equal(events.some(event=>event.type==="error"),false);
 } finally {ws.close();await once(ws,"close");}
});

test("WebSocket réelle : arrêt du préflight, reprise avant sa réponse tardive et aucun ancien message", async () => {
  const conversation = db.createConversation("Arrêt préflight", "direct", project.id);
  let release!: () => void;
  let started = false;
  let healthCalls = 0;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const health = mock.method(connector, "healthCheck", async () => {
    healthCalls++;
    if (healthCalls === 1) {
      started = true;
      await blocked;
      return { ok: false, available: false, authenticated: false, failed: true, detail: "ancien préflight tardif" };
    }
    return { ok: true, available: true, authenticated: true, detail: "nouvelle demande" };
  });
  const { ws, events } = await connect();
  const before = calls().length;
  try {
    const send = { type: "send", conversationId: conversation.id, mode: "direct", participantIds: ["claude"] };
    ws.send(JSON.stringify({ ...send, text: "ANNULEE_AVANT_ENVOI" }));
    await waitFor(() => started, () => events);
    ws.send(JSON.stringify({ type: "stop", conversationId: conversation.id }));
    await waitFor(() => events.some(e => e.type === "discussion.stopped"), () => events);
    assert.equal(db.listMessages(conversation.id).length, 0);
    assert.equal(calls().length, before);
    ws.send(JSON.stringify({ ...send, text: "NOUVELLE_DEMANDE_APRES_ARRET" }));
    await waitFor(() => events.filter(e => e.type === "turn.complete").length === 2, () => events);
    assert.equal(calls().slice(before).filter(row => row.event === "complete").length, 1);
    assert.equal(db.listMessages(conversation.id).some(m => m.content === "ANNULEE_AVANT_ENVOI"), false);
    assert.equal(events.some(e => e.type === "error"), false);
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(registry.isConnectorOperational(connector), true);
  } finally {
    release(); health.mock.restore(); ws.close(); await once(ws, "close");
  }
});
