import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatTurn } from "../connectors/types.ts";
import { compileContextWindow, withCompiledContext } from "./window.ts";

function makeTurn(index: number): ChatTurn {
  const role = index % 2 === 0 ? "user" : "assistant";
  return {
    role,
    name: role === "user" ? "Vous" : "Claude",
    content: `tour-${index} ${"x".repeat(900)}`,
  };
}

test("la fenêtre conserve les échanges récents sous les plafonds", () => {
  const history = Array.from({ length: 40 }, (_, index) => makeTurn(index));
  const result = compileContextWindow(history, {
    maxChars: 8_000,
    maxTurns: 8,
    anchorChars: 512,
  });

  assert.ok(result.history.length <= 8);
  assert.ok(result.includedChars <= 8_000);
  assert.match(result.history.at(-1)!.content, /tour-39/);
  assert.ok(result.omittedTurns > 0);
});

test("le premier objectif utilisateur est conservé comme ancre", () => {
  const history: ChatTurn[] = [
    { role: "user", name: "Vous", content: "Construire Boby sans API payante." },
    ...Array.from({ length: 20 }, (_, index) => makeTurn(index + 1)),
  ];
  const result = compileContextWindow(history, {
    maxChars: 8_000,
    maxTurns: 6,
    anchorChars: 600,
  });

  assert.equal(result.history[0]!.name, "Objectif initial");
  assert.match(result.history[0]!.content, /sans API payante/);
  assert.match(result.history.at(-1)!.content, /tour-20/);
});

test("un très long message conserve son début et sa fin", () => {
  const content = `DEBUT-${"a".repeat(12_000)}-FIN`;
  const result = compileContextWindow(
    [{ role: "user", name: "Vous", content }],
    { maxChars: 8_000, maxTurns: 4, anchorChars: 512 },
  );

  assert.equal(result.history.length, 1);
  assert.match(result.history[0]!.content, /^DEBUT-/);
  assert.match(result.history[0]!.content, /contexte tronqué/);
  assert.match(result.history[0]!.content, /-FIN$/);
  assert.ok(result.includedChars <= 8_000);
});

test("la requête d'origine n'est jamais mutée", () => {
  const history = Array.from({ length: 16 }, (_, index) => makeTurn(index));
  const request = { prompt: "Continue.", history };
  const compacted = withCompiledContext(request, { maxChars: 8_000, maxTurns: 5 });

  assert.notEqual(compacted, request);
  assert.notEqual(compacted.history, history);
  assert.equal(history.length, 16);
  assert.ok(compacted.history.length <= 5);
});

test("les tours vides sont ignorés", () => {
  const result = compileContextWindow(
    [
      { role: "user", name: "Vous", content: "   " },
      { role: "assistant", name: "Claude", content: " réponse " },
    ],
    { maxChars: 8_000, maxTurns: 4, anchorChars: 512 },
  );

  assert.deepEqual(result.history, [
    { role: "assistant", name: "Claude", content: "réponse" },
  ]);
});
