import { test } from "node:test";
import assert from "node:assert/strict";

import type { AskRequest } from "./types.ts";
import { flattenPrompt, toRoleMessages } from "./prompt.ts";

function request(prompt: string): AskRequest {
  return { prompt, history: [], system: "" };
}

test("les deux constructeurs injectent ORANGE LAB exactement une fois", () => {
  const req = request("Active ORANGE LAB.");
  const flat = flattenPrompt(req);
  assert.equal(flat.match(/\[Skill actif — ORANGE LAB\]/g)?.length, 1);

  const messages = toRoleMessages(req);
  const systemMessages = messages.filter((message) => message.role === "system");
  assert.equal(systemMessages.length, 1);
  assert.equal(
    systemMessages[0]!.content.match(/\[Skill actif — ORANGE LAB\]/g)?.length,
    1,
  );
});

test("les deux constructeurs restent inchangés sur une tâche ordinaire", () => {
  const req = request("Réécris ce paragraphe.");
  assert.doesNotMatch(flattenPrompt(req), /Skill actif — ORANGE LAB/);
  const allMessages = toRoleMessages(req).map((message) => message.content).join("\n");
  assert.doesNotMatch(allMessages, /Skill actif — ORANGE LAB/);
});
