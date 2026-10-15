import { strict as assert } from "node:assert";
import { test } from "node:test";
import { QUICK_ENTRY_HEIGHT, QUICK_ENTRY_WIDTH, quickEntryBounds, quickEntryText, registerQuickEntry } from "./quick-entry.ts";

test("raccourci déjà pris : signalé, jamais réenregistré", () => {
  const calls: string[] = [];
  const free = { isRegistered: () => false, register: (a: string) => (calls.push(a), true) };
  assert.equal(registerQuickEntry(free, "Alt+Space", () => {}), true);
  assert.equal(registerQuickEntry({ isRegistered: () => true, register: () => true }, "Alt+Space", () => {}), false);
  assert.equal(registerQuickEntry({ isRegistered: () => false, register: () => false }, "Alt+Space", () => {}), false);
  assert.equal(registerQuickEntry({ isRegistered: () => false, register: () => { throw new Error("x"); } }, "Alt+Space", () => {}), false);
  assert.deepEqual(calls, ["Alt+Space"]);
});

test("fenêtre centrée, dans l'écran", () => {
  assert.deepEqual(quickEntryBounds({ x: 0, y: 0, width: 1440, height: 900 }), { x: 400, y: 198, width: QUICK_ENTRY_WIDTH, height: QUICK_ENTRY_HEIGHT });
  const small = quickEntryBounds({ x: 100, y: 0, width: 500, height: 60 });
  assert.deepEqual(small, { x: 100, y: 0, width: 500, height: 60 });
});

test("texte envoyé : nettoyé, vide ou démesuré refusé", () => {
  assert.equal(quickEntryText("  Bonjour  "), "Bonjour");
  for (const raw of ["   ", 42, null, "x".repeat(20_001)]) assert.equal(quickEntryText(raw), null);
});
