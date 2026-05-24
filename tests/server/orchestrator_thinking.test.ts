// PR-UX-V2 — Tests unitaires :
//   - effectiveShareThinking() : défaut ON pour debate/discussion, OFF
//     pour direct/group, override par SendCommand.shareThinking
//   - buildThinkingPrefix() : composition des balises <agent_thinking>
//     avec troncature à 4000 chars + escape ID
//   - insertMessage/listMessages : colonne `thinking` persistée et relue

import { strict as assert } from "node:assert";
import { describe, it, before } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// DB temporaire AVANT import db.ts.
const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-think-unit-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const dbMod = await import("../../src/server/db.ts");
const orchMod = await import("../../src/server/orchestrator.ts");

describe("effectiveShareThinking()", () => {
  it("défaut ON pour debate", () => {
    const r = orchMod.effectiveShareThinking({
      type: "send",
      conversationId: "c1",
      mode: "debate",
      text: "x",
      participantIds: ["a"],
    });
    assert.equal(r, true);
  });
  it("défaut ON pour discussion", () => {
    const r = orchMod.effectiveShareThinking({
      type: "send",
      conversationId: "c1",
      mode: "discussion",
      text: "x",
      participantIds: ["a"],
    });
    assert.equal(r, true);
  });
  it("défaut OFF pour direct", () => {
    const r = orchMod.effectiveShareThinking({
      type: "send",
      conversationId: "c1",
      mode: "direct",
      text: "x",
      participantIds: ["a"],
    });
    assert.equal(r, false);
  });
  it("défaut OFF pour group", () => {
    const r = orchMod.effectiveShareThinking({
      type: "send",
      conversationId: "c1",
      mode: "group",
      text: "x",
      participantIds: ["a"],
    });
    assert.equal(r, false);
  });
  it("override true respecté en mode direct", () => {
    const r = orchMod.effectiveShareThinking({
      type: "send",
      conversationId: "c1",
      mode: "direct",
      text: "x",
      participantIds: ["a"],
      shareThinking: true,
    });
    assert.equal(r, true);
  });
  it("override false respecté en mode debate", () => {
    const r = orchMod.effectiveShareThinking({
      type: "send",
      conversationId: "c1",
      mode: "debate",
      text: "x",
      participantIds: ["a"],
      shareThinking: false,
    });
    assert.equal(r, false);
  });
});

describe("buildThinkingPrefix()", () => {
  function fakeMsg(authorId: string, thinking: string | null) {
    return {
      id: `id-${authorId}`,
      conversation_id: "c1",
      role: "assistant" as const,
      author_id: authorId,
      author_name: authorId,
      tier: 1,
      round: 1,
      content: "",
      status: "done" as const,
      meta: {},
      thinking,
      created_at: new Date().toISOString(),
    };
  }

  it("renvoie chaîne vide si aucun message n'a de thinking", () => {
    const r = orchMod.buildThinkingPrefix([
      fakeMsg("a", null),
      fakeMsg("b", ""),
    ]);
    assert.equal(r, "");
  });
  it("compose une balise <agent_thinking name=...> par IA", () => {
    const r = orchMod.buildThinkingPrefix([
      fakeMsg("claude", "Je pense que A."),
      fakeMsg("codex", "Je critique A."),
    ]);
    assert.match(r, /<agent_thinking name="claude">/);
    assert.match(r, /Je pense que A\./);
    assert.match(r, /<agent_thinking name="codex">/);
    assert.match(r, /Je critique A\./);
    assert.match(r, /<\/agent_thinking>/);
  });
  it("tronque un thinking de plus de 4000 chars", () => {
    const long = "x".repeat(5000);
    const r = orchMod.buildThinkingPrefix([fakeMsg("a", long)]);
    assert.match(r, /\[tronqué\]/);
    assert.ok(r.length < 5000 + 500, "le prefix doit être bien plus court que l'input");
  });
  it("ignore les messages sans thinking dans une liste mixte", () => {
    const r = orchMod.buildThinkingPrefix([
      fakeMsg("a", "réfléchi A"),
      fakeMsg("b", null),
      fakeMsg("c", "réfléchi C"),
    ]);
    assert.match(r, /name="a"/);
    assert.match(r, /name="c"/);
    assert.doesNotMatch(r, /name="b"/);
  });
});

describe("DB : colonne thinking sur messages (PR-UX-V2)", () => {
  let convId: string;
  before(() => {
    const c = dbMod.createConversation("test-thinking", "direct", null);
    convId = c.id;
  });

  it("insertMessage accepte thinking et le persiste", () => {
    const m = dbMod.insertMessage({
      conversation_id: convId,
      role: "assistant",
      author_id: "test-agent",
      author_name: "Test",
      content: "résultat",
      thinking: "raisonnement interne",
      status: "done",
    });
    assert.equal(m.thinking, "raisonnement interne");
    const reread = dbMod.listMessages(convId);
    const fromDb = reread.find((x) => x.id === m.id);
    assert.equal(fromDb?.thinking, "raisonnement interne");
  });

  it("insertMessage sans thinking → thinking null", () => {
    const m = dbMod.insertMessage({
      conversation_id: convId,
      role: "assistant",
      author_id: "no-thinker",
      author_name: "NoThink",
      content: "juste un résultat",
      status: "done",
    });
    assert.equal(m.thinking, null);
  });

  it("updateMessage peut mettre à jour thinking", () => {
    const m = dbMod.insertMessage({
      conversation_id: convId,
      role: "assistant",
      author_id: "to-update",
      author_name: "U",
      content: "",
      status: "streaming",
    });
    assert.equal(m.thinking, null);
    dbMod.updateMessage(m.id, { thinking: "pensée arrivée tard", status: "done" });
    const reread = dbMod.listMessages(convId).find((x) => x.id === m.id)!;
    assert.equal(reread.thinking, "pensée arrivée tard");
    assert.equal(reread.status, "done");
  });
});
