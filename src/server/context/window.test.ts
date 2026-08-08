import assert from "node:assert/strict";
import { test } from "node:test";

import type { AskRequest, ChatTurn } from "../connectors/types.ts";
import { boundAskRequest, buildContextWindow } from "./window.ts";

function makeTurn(index: number): ChatTurn {
  const role: ChatTurn["role"] = index % 2 === 0 ? "user" : "assistant";
  return {
    role,
    name: role === "user" ? "Vous" : "Claude",
    content: `tour-${index} ${"x".repeat(900)}`,
  };
}

test("buildContextWindow conserve les tours récents sous les deux plafonds", () => {
  const history = Array.from({ length: 40 }, (_, index) => makeTurn(index));
  const result = buildContextWindow(history, {
    maxChars: 8_000,
    maxTurns: 8,
    anchorChars: 512,
  });

  assert.ok(result.history.length <= 8);
  assert.ok(result.includedChars <= 8_000);
  assert.match(result.history.at(-1)!.content, /tour-39/);
  assert.ok(result.omittedTurns > 0);
});

test("buildContextWindow conserve l'objectif initial lorsqu'il sortirait de la fenêtre", () => {
  const history: ChatTurn[] = [
    { role: "user", name: "Vous", content: "Construire Boby sans API payante." },
    ...Array.from({ length: 20 }, (_, index) => makeTurn(index + 1)),
  ];

  const result = buildContextWindow(history, {
    maxChars: 8_000,
    maxTurns: 6,
    anchorChars: 600,
  });

  assert.equal(result.history[0]!.name, "Objectif initial (Context OS)");
  assert.match(result.history[0]!.content, /Boby sans API payante/);
  assert.match(result.history.at(-1)!.content, /tour-20/);
});

test("buildContextWindow garde le début et la fin d'un message surdimensionné", () => {
  const giant = `DEBUT-${"a".repeat(12_000)}-FIN`;
  const result = buildContextWindow(
    [{ role: "user", name: "Vous", content: giant }],
    { maxChars: 8_000, maxTurns: 4 },
  );

  assert.equal(result.history.length, 1);
  assert.match(result.history[0]!.content, /^DEBUT-/);
  assert.match(result.history[0]!.content, /Context OS/);
  assert.match(result.history[0]!.content, /-FIN$/);
  assert.ok(result.includedChars <= 8_000);
});

test("boundAskRequest ne modifie ni la requête ni l'historique sources", () => {
  const history = Array.from({ length: 16 }, (_, index) => makeTurn(index));
  const request: AskRequest = {
    prompt: "Continue.",
    history,
  };

  const bounded = boundAskRequest(request, {
    maxChars: 8_000,
    maxTurns: 5,
  });

  assert.notEqual(bounded, request);
  assert.notEqual(bounded.history, request.history);
  assert.equal(request.history.length, 16);
  assert.ok(bounded.history.length <= 5);
});

test("buildContextWindow ignore les tours vides", () => {
  const result = buildContextWindow(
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
