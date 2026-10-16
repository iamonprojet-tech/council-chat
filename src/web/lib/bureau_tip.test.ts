import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSpent, tipRows } from "./bureau_tip.ts";
import { parisTime } from "./bureau_state.ts";
import { formatUsd } from "./shell_v2.ts";

const agent = { place: "à son poste", line: "Rédiger le devis Perrin", status: "working" };

test("info-bulle : action, heure, coût du jour et source réels", () => {
  const at = Date.UTC(2026, 9, 16, 12, 5);
  const rows = tipRows(agent, { verb: "lire", object: "devis.pdf", source: "tool", run: "r", at }, 0.42);
  assert.deepEqual(rows, [
    ["Lieu", "à son poste"], ["Action", "lit devis.pdf"], ["Depuis", parisTime(at)],
    ["Coût du jour", formatUsd(0.42)], ["Source", "outil utilisé par l'IA"],
  ]);
  assert.equal(tipRows(agent, { verb: "reflechit", source: "thinking", run: "m", at }, 0)[1][1], "réfléchit");
  assert.equal(tipRows(agent, { verb: "feuvert", source: "state", run: "r", at }, 0)[4][1], "état signalé par l'IA");
});

test("info-bulle : ce qui n'est pas établi s'affiche « inconnu »", () => {
  assert.deepEqual(tipRows(agent, null, null), [
    ["Lieu", "à son poste"], ["Action", "Rédiger le devis Perrin"], ["Depuis", "inconnu"], ["Coût du jour", "inconnu"], ["Source", "état relu par boby"],
  ]);
  assert.deepEqual(tipRows({ ...agent, status: "unknown" }, null, undefined).slice(3), [["Coût du jour", "inconnu"], ["Source", "inconnu"]]);
});

test("dépense du jour par IA : seul un nombre compté par boby fait foi", () => {
  const spent = parseSpent({ ok: true, providers: [{ id: "claude", spent_today_usd: 1.5 }, { id: "gemini", spent_today_usd: null }, { id: "kimi", spent_today_usd: "3" }, { id: 4 }] });
  assert.deepEqual([...spent], [["claude", 1.5]]);
  assert.equal(parseSpent(null).size, 0);
  assert.equal(parseSpent({ providers: "x" }).size, 0);
});

test("info-bulle : une action longue (titre de tâche reçu tel quel) est bornée", () => {
  const long = "x".repeat(500);
  const action = tipRows({ ...agent, line: long }, null, null)[1][1];
  assert.equal(action.length, 120);
  assert.ok(action.endsWith("…"));
});
