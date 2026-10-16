import { strict as assert } from "node:assert";
import { test } from "node:test";

import { EMPTY_HISTORY, groupByStatus, markSeen, trackTurns } from "./live_history.ts";
import type { Message, ServerEvent } from "./types.ts";

const created = (conversation_id: string, role: Message["role"], status: Message["status"]): ServerEvent => ({
  type: "message.created",
  message: {
    id: `m-${conversation_id}-${role}`, conversation_id, role, author_id: "claude", author_name: "Claude", tier: 1, round: 1,
    content: "", status, meta: {}, thinking: null, created_at: "2026-10-15T20:00:00Z",
  },
});

test("trackTurns : une réponse qui commence marque « en cours » ; la fin du tour libère, non lue si vous étiez ailleurs", () => {
  let h = trackTurns(EMPTY_HISTORY, created("a", "user", "done"), "a");
  assert.equal(h.running.size, 0, "votre message ne marque rien");
  h = trackTurns(h, created("a", "assistant", "streaming"), "a");
  h = trackTurns(h, created("b", "assistant", "pending"), "a");
  assert.deepEqual([...h.running], ["a", "b"]);
  assert.equal(trackTurns(h, created("a", "assistant", "streaming"), "a"), h, "déjà marquée : même état");
  h = trackTurns(h, { type: "turn.complete", conversationId: "a" }, "a");
  h = trackTurns(h, { type: "discussion.stopped", conversationId: "b" }, "a");
  assert.equal(h.running.size, 0);
  assert.deepEqual([...h.unseen], ["b"], "« a » était à l'écran : déjà lue");
  assert.equal(trackTurns(h, { type: "turn.complete", conversationId: "zzz" }, null), h, "tour inconnu : rien ne change");
  h = markSeen(h, "b");
  assert.equal(h.unseen.size, 0);
  assert.equal(markSeen(h, null), h);
});

test("groupByStatus : en cours puis non lues en tête, comptées ; le reste dans son ordre ; rien à faire sans état", () => {
  const groups = [
    { label: "Aujourd’hui", items: [{ id: "a" }, { id: "b" }, { id: "c" }] },
    { label: "Hier", items: [{ id: "d" }] },
  ];
  assert.equal(groupByStatus(groups, EMPTY_HISTORY), groups);
  const out = groupByStatus(groups, { running: new Set(["c", "d"]), unseen: new Set(["a"]) });
  assert.deepEqual(out.map((g) => [g.label, g.items.map((i) => i.id)]), [
    ["En cours · 2", ["c", "d"]],
    ["Terminées, non lues · 1", ["a"]],
    ["Aujourd’hui", ["b"]],
  ]);
});

test("trackTurns : une mission du moteur Projet finit avec son message, sans fin de tour", () => {
  const engine: ServerEvent = { ...created("p", "assistant", "streaming") } as ServerEvent;
  if (engine.type === "message.created") engine.message.author_id = "engine";
  let h = trackTurns(EMPTY_HISTORY, engine, null);
  assert.deepEqual([...h.running], ["p"]);
  h = trackTurns(h, { type: "message.done", messageId: "m-p-assistant", status: "done" }, null);
  assert.equal(h.running.size, 0);
  assert.deepEqual([...h.unseen], ["p"]);
  assert.equal(trackTurns(h, { type: "message.done", messageId: "autre", status: "done" }, null), h);
});
