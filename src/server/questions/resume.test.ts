// Spec 006 — commande de relance construite à partir du fil (fonction pure).

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { Conversation, Message } from "../db.ts";
import { buildResumeCommand } from "./resume.ts";

function conv(mode: Conversation["mode"], projectId: string | null = null): Conversation {
  return {
    id: "conv-1", title: "t", mode, context_path: null, project_id: projectId,
    created_at: "2026-10-13T00:00:00.000Z", updated_at: "2026-10-13T00:00:00.000Z",
  };
}

function msg(role: Message["role"], author: string, status: Message["status"] = "done"): Message {
  return {
    id: `${role}-${author}-${Math.random()}`, conversation_id: "conv-1", role, author_id: author,
    author_name: author, tier: 1, round: 0, content: "x", status, meta: {}, thinking: null,
    created_at: "2026-10-13T00:00:00.000Z",
  };
}

const known = (id: string) => ["claude", "codex", "kimi"].includes(id);

describe("buildResumeCommand", () => {
  it("reprend les IA ayant répondu, les plus récentes d'abord, sans doublon ni inconnu", () => {
    const cmd = buildResumeCommand({
      conversation: conv("direct"),
      messages: [
        msg("user", "user"), msg("assistant", "claude"), msg("assistant", "safety"),
        msg("assistant", "codex"), msg("assistant", "claude"), msg("assistant", "kimi", "error"),
      ],
      text: "Réponse à la question « q » : r",
      meta: { question_id: "q1" },
      isKnownConnector: known,
    });
    assert.deepEqual(cmd, {
      type: "send",
      conversationId: "conv-1",
      mode: "direct",
      text: "Réponse à la question « q » : r",
      participantIds: ["claude", "codex"],
      judgeId: "claude",
      meta: { question_id: "q1" },
    });
  });

  it("null quand aucune IA connue n'a parlé", () => {
    assert.equal(buildResumeCommand({
      conversation: conv("debate"), messages: [msg("user", "user"), msg("assistant", "inconnu")],
      text: "t", meta: {}, isKnownConnector: known,
    }), null);
    assert.equal(buildResumeCommand({
      conversation: conv("debate"), messages: [], text: "t", meta: {}, isKnownConnector: known,
    }), null);
  });

  it("garde le dernier juge connu et confirme la cible en mode projet", () => {
    const debate = buildResumeCommand({
      conversation: conv("debate"),
      messages: [msg("assistant", "claude"), msg("assistant", "codex"), msg("judge", "kimi")],
      text: "t", meta: {}, isKnownConnector: known,
    });
    assert.equal(debate?.judgeId, "kimi");
    assert.deepEqual(debate?.participantIds, ["codex", "claude"]);
    assert.equal(debate?.expectedProjectId, undefined);

    const projet = buildResumeCommand({
      conversation: conv("projet", "proj-9"),
      messages: [msg("assistant", "claude")],
      text: "t", meta: {}, isKnownConnector: known,
    });
    assert.equal(projet?.mode, "projet");
    assert.equal(projet?.expectedProjectId, "proj-9");
  });
});
