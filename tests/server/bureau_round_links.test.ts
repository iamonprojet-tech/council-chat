// Bureau v3 (PR 7, enveloppes) : `round.start` dit qui transmet sa réponse à qui au début du tour,
// d'après ce que l'orchestrateur passe réellement aux IA. Connecteurs simulés ; une réponse en échec ne part pas.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-round-links-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const { createConversation } = await import("../../src/server/db.ts");
const { runBoss, runDebate } = await import("../../src/server/orchestrator.ts");
type Connector = import("../../src/server/connectors/types.ts").Connector;
type ServerEvent = import("../../src/server/protocol.ts").ServerEvent;

const fake = (id: string, fails = false): Connector => ({
  id, displayName: id, tier: 1, kind: "cli",
  requiresManualLogin: () => false, supportsGroupDebate: () => true, supportsStreaming: () => false,
  sendMessage: async () => ({ connectorId: id, internal: null }),
  async *fetchReply() { if (fails) throw new Error("hors service"); yield { delta: `${id} répond.` }; },
  healthCheck: async () => ({ ok: true, detail: "test" }),
});
const links = (events: ServerEvent[], round: number): string[] => {
  const e = events.find((x) => x.type === "round.start" && x.round === round);
  return e && e.type === "round.start" && e.links ? e.links.map((l) => `${l.from}>${l.to}`).sort() : [];
};
const play = async (run: typeof runDebate, participants: Connector[], judgeId?: string): Promise<ServerEvent[]> => {
  const events: ServerEvent[] = [];
  const conv = createConversation("liens", "debate");
  const ids = participants.map((p) => p.id);
  await run({ type: "send", conversationId: conv.id, mode: "debate", text: "Faut-il garder le cache ?", participantIds: ids, judgeId }, participants, [], (e) => events.push(e), undefined, undefined, null);
  return events;
};

describe("round.start : liens réels entre IA", () => {
  it("débat : tour 2 = chaque réponse aboutie du tour 1 vers les autres ; tour 3 = tout vers le juge", async () => {
    const events = await play(runDebate, [fake("claude"), fake("codex"), fake("kimi", true)], "codex");
    assert.deepEqual(links(events, 1), [], "tour 1 : personne ne transmet rien");
    assert.deepEqual(links(events, 2), ["claude>codex", "claude>kimi", "codex>claude", "codex>kimi"], "Kimi en échec n'envoie rien");
    assert.deepEqual(links(events, 3), ["claude>codex"]);
  });
  it("chef : son plan part vers les auditeurs, leurs retours reviennent au chef", async () => {
    const events = await play(runBoss, [fake("claude"), fake("codex"), fake("kimi", true)]);
    assert.deepEqual(links(events, 2), ["claude>codex", "claude>kimi"]);
    assert.deepEqual(links(events, 3), ["codex>claude"]);
  });
});
