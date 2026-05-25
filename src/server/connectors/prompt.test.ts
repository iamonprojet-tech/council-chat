// Brief 1 v0.89.4 — tests filtre anti-leak mock dans flattenPrompt/toRoleMessages.
import { test } from "node:test";
import assert from "node:assert/strict";

import { flattenPrompt, toRoleMessages } from "./prompt.ts";
import type { AskRequest, ChatTurn } from "./types.ts";

function buildReq(history: ChatTurn[]): AskRequest {
  return {
    prompt: "Continue.",
    system: "",
    mode: "group",
    history,
  } as AskRequest;
}

const turnReal: ChatTurn = {
  role: "assistant",
  name: "Claude",
  content: "Voici une analyse réelle de la situation.",
};
const turnMock: ChatTurn = {
  role: "assistant",
  name: "Mistral",
  content: "[Mistral (Mock)] Réponse simulée. (aucune clé API)",
};

test("flattenPrompt: exclut les turns mock de l'history", () => {
  const out = flattenPrompt(buildReq([turnReal, turnMock]));
  assert.match(out, /Claude:.*analyse réelle/);
  assert.doesNotMatch(out, /\(Mock\)/);
  assert.doesNotMatch(out, /Mistral:.*Réponse simulée/);
});

test("toRoleMessages: exclut les turns mock de l'history", () => {
  const msgs = toRoleMessages(buildReq([turnReal, turnMock]));
  const allContent = msgs.map((m) => m.content).join("\n");
  assert.match(allContent, /analyse réelle/);
  assert.doesNotMatch(allContent, /\(Mock\)/);
});

test("flattenPrompt: passe-through quand pas de mock dans history", () => {
  const out = flattenPrompt(buildReq([turnReal]));
  assert.match(out, /analyse réelle/);
});

test("toRoleMessages: history vide reste vide (juste user)", () => {
  const msgs = toRoleMessages(buildReq([]));
  // Au moins 1 message user, peut-être 1 system (constitution).
  const userMsgs = msgs.filter((m) => m.role === "user");
  assert.equal(userMsgs.length, 1);
  assert.equal(userMsgs[0]!.content, "Continue.");
});
