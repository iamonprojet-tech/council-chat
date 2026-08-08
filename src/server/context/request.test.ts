import assert from "node:assert/strict";
import { test } from "node:test";

import type { AskRequest, ChatTurn } from "../connectors/types.ts";
import { compactAskRequest, compactHistory } from "./request.ts";

function turn(index: number, role: ChatTurn["role"] = index % 2 === 0 ? "user" : "assistant"): ChatTurn {
  return {
    role,
    name: role === "user" ? "Vous" : "Claude",
    content: `tour-${index} ${"x".repeat(900)}`,
  };
}

test("compactHistory conserve les tours récents sous les deux plafonds", () => {
  const history = Array.from({ length: 40 }, (_, index) => turn(index));
  const result = compactHistory(history, {
    maxChars: 8_000,
    maxTurns: 8,
    anchorChars: 512,
  });

  assert.ok(result.history.length <= 8);
  assert.ok(result.includedChars <= 8_000);
  assert.match(result.history.at(-1)!.content, /tour-39/);
  assert.ok(result.omittedTurns > 0);
});

test("compactHistory ancre le premier objectif utilisateur lorsqu'il est ancien", () => {
  const history: ChatTurn[] = [
    { role: "system", name: "Système", content: "règle" },
    { role: "user", name: "Vous", content: "Construire le projet Genesis sans API." },
    ...Array.from({ length: 20 }, (_, index) => turn(index + 2)),
  ];

  const result = compactHistory(history, {
    maxChars: 8_000,
    maxTurns: 6,
    anchorChars: 600,
  });

  assert.equal(result.history[0]!.name, "Objectif initial (Context OS)");
  assert.match(result.history[0]!.content, /Genesis sans API/);
  assert.match(result.history[0]!.content, /mémoire projet/);
  assert.match(result.history.at(-1)!.content, /tour-21/);
});

test("compactHistory garde le début et la fin d'un message surdimensionné", () => {
  const giant = `DEBUT-${"a".repeat(12_000)}-FIN`;
  const result = compactHistory(
    [{ role: "user", name: "Vous", content: giant }],
    { maxChars: 8_000, maxTurns: 4 },
  );

  assert.equal(result.history.length, 1);
  assert.match(result.history[0]!.content, /^DEBUT-/);
  assert.match(result.history[0]!.content, /Context OS/);
  assert.match(result.history[0]!.content, /-FIN$/);
  assert.ok(result.includedChars <= 8_000);
});

test("compactAskRequest ne modifie pas l'historique source", () => {
  const history = Array.from({ length: 16 }, (_, index) => turn(index));
  const request: AskRequest = {
    prompt: "Continue.",
    history,
  };

  const compacted = compactAskRequest(request, {
    maxChars: 8_000,
    maxTurns: 5,
  });

  assert.notEqual(compacted, request);
  assert.notEqual(compacted.history, request.history);
  assert.equal(request.history.length, 16);
  assert.ok(compacted.history.length <= 5);
});

test("compactHistory ignore les tours vides", () => {
  const result = compactHistory(
    [
      { role: "user", name: "Vous", content: "   " },
      { role: "assistant", name: "Claude", content: " réponse " },
    ],
    { maxChars: 8_000, maxTurns: 4 },
  );

  assert.deepEqual(result.history, [
    { role: "assistant", name: "Claude", content: "réponse" },
  ]);
});
