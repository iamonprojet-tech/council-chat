import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, mock } from "node:test";
const scratch = mkdtempSync(join(tmpdir(), "boby-provenance-"));
for (const [key, file] of Object.entries({ BOBY_DATA_ROOT: "data", BOBY_DB_PATH: "test.sqlite", BOBY_KEYCHAIN_FILE: "keychain.json", BOBY_LOG_DIR: "logs", BOBY_AUDIT_JSONL_PATH: "audit.jsonl" })) process.env[key] = join(scratch, file);
const fake = join(scratch, "claude");
process.env.CLAUDE_CLI = fake;
const db = await import("../../src/server/db.ts");
const registry = await import("../../src/server/connectors/registry.ts");
const { runTurn } = await import("../../src/server/orchestrator.ts");
const connector = registry.getConnector("claude")!;
// Ce faux CLI vérifie le protocole de provenance, pas le sandbox natif.
Object.defineProperty(connector, "supportsAtelier", { value: false, configurable: true });
mock.method(connector, "healthCheck", async () => ({ ok: true, available: true, authenticated: true, detail: "fixture" }));
for (const key of ["cli_hooks.enabled", "boby_context.enabled", "memory_v2.enabled", "answer.search_grounding.enabled", "agency.enabled"]) db.setSetting(key, "false");
after(() => { mock.restoreAll(); db.db.close(); rmSync(scratch, { recursive: true, force: true }); });

for (const known of [true, false]) test(`vrai flux CLI, pont OFF : provenance ${known ? "connue" : "absente"} persistée et diffusée`, async () => {
  const events = [
    ...(known ? [{ type: "assistant", message: { model: "claude-sonnet-4-5-20250929" } }] : []),
    { type: "result", result: "Réponse locale.", ...(known ? { total_cost_usd: 0.002, usage: { input_tokens: 10, output_tokens: 4 } } : {}) },
  ];
  writeFileSync(fake, "#!/bin/sh\ncat >/dev/null\ncat <<'JSONL'\n" + events.map(e => JSON.stringify(e)).join("\n") + "\nJSONL\n");
  chmodSync(fake, 0o755);
  registry._resetInferenceHealthForTest();
  registry.setKilled("claude", false);
  const conversation = db.createConversation("Provenance", "direct", null);
  const emitted: import("../../src/server/protocol.ts").ServerEvent[] = [];
  await runTurn({ type: "send", conversationId: conversation.id, mode: "direct", text: "Bonjour", participantIds: ["claude"], models: { claude: "sonnet" } }, e => emitted.push(e));
  const answer = db.listMessages(conversation.id).find(m => m.role === "assistant")!;
  assert.equal(answer.content, "Réponse locale.");
  assert.deepEqual(answer.meta.provenance, {
    chosenModel: "sonnet", sentModel: "sonnet", returnedModel: known ? "claude-sonnet-4-5-20250929" : null,
    source: "claude-cli", usage: known ? { input_tokens: 10, output_tokens: 4 } : null,
    providerEstimatedUsd: known ? 0.002 : null, measuredCostUsd: null,
  });
  const done = emitted.find(e => e.type === "message.done" && e.messageId === answer.id);
  assert.deepEqual(done?.type === "message.done" && done.meta, answer.meta);
});

test("une erreur après réception du coût conserve sa provenance en base et en direct", async () => {
  writeFileSync(fake, "#!/bin/sh\ncat >/dev/null\ncat <<'JSONL'\n" + JSON.stringify({ type: "result", is_error: true, result: "failure", total_cost_usd: 0.003, usage: { output_tokens: 8 } }) + "\nJSONL\n");
  registry._resetInferenceHealthForTest();
  const conversation = db.createConversation("Erreur provenance", "direct", null);
  const emitted: import("../../src/server/protocol.ts").ServerEvent[] = [];
  await runTurn({ type: "send", conversationId: conversation.id, mode: "direct", text: "Bonjour", participantIds: ["claude"] }, e => emitted.push(e));
  const answer = db.listMessages(conversation.id).find(m => m.role === "assistant")!;
  assert.equal(answer.status, "error");
  assert.equal((answer.meta.provenance as { providerEstimatedUsd: number }).providerEstimatedUsd, 0.003);
  const done = emitted.find(e => e.type === "message.done" && e.messageId === answer.id);
  assert.deepEqual(done?.type === "message.done" && done.meta, answer.meta);
});

test("choix utilisateur, modèle transmis et modèle retourné gardent trois valeurs distinctes", async () => {
  registry._resetInferenceHealthForTest();
  const send = mock.method(connector, "sendMessage", async () => ({ connectorId: "claude", sentModel: "provider-alias", internal: null }));
  const reply = mock.method(connector, "fetchReply", async function* () { yield { delta: "OK", provenance: { returnedModel: "resolved-model", chosenModel: "forged", sentModel: "forged", measuredCostUsd: 99 } }; });
  try {
    const conversation = db.createConversation("Trois identités", "direct", null);
    await runTurn({ type: "send", conversationId: conversation.id, mode: "direct", text: "Bonjour", participantIds: ["claude"], models: { claude: "sonnet" } }, () => {});
    const p = db.listMessages(conversation.id).find(m => m.role === "assistant")!.meta.provenance as Record<string, unknown>;
    assert.deepEqual([p.chosenModel, p.sentModel, p.returnedModel], ["sonnet", "provider-alias", "resolved-model"]);
    assert.equal(p.measuredCostUsd, null);
  } finally { send.mock.restore(); reply.mock.restore(); }
});
