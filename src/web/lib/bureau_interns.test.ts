import assert from "node:assert/strict";
import { test } from "node:test";
import { internEnds, reduceInterns, seatInterns, subtasks, type Interns } from "./bureau_interns.ts";
import type { ServerEvent } from "./types.ts";

const hook = (event: string, toolName: string, toolUseId: string, extra: Record<string, unknown> = {}): ServerEvent =>
  ({ type: "cli.hook", runId: "chat-1", kind: "chat", agent: "claude", seq: 1, ts: "", event, toolName, toolUseId, ...(event === "PreToolUse" ? { decision: "allow" } : {}), ...extra }) as ServerEvent;
const play = (events: ServerEvent[], s: Interns = {}): Interns => events.reduce((acc, e, i) => reduceInterns(acc, e, 1_000 + i), s);
const open = (s: Interns): string[] => Object.values(s).map((i) => i.key.split("\n")[1]).sort();

// Flux enregistré : ordre réel des appels de l'outil `Agent` (nom actuel de `Task` dans Claude Code) et de leurs
// fins dans un journal de session du 16 octobre 2026 (identifiants raccourcis), entrecoupé des outils des sous-agents.
const RECORDED: Array<[string, string, string]> = [
  ["PreToolUse", "Agent", "aM8dYM"], ["PreToolUse", "Agent", "mtzGyn"], ["PreToolUse", "Agent", "zgiAhu"],
  ["PreToolUse", "Bash", "b1"], ["PostToolUse", "Agent", "aM8dYM"], ["PostToolUse", "Bash", "b1"], ["PostToolUse", "Agent", "mtzGyn"],
  ["PostToolUse", "Agent", "zgiAhu"], ["PreToolUse", "Agent", "HUHE91"], ["PreToolUse", "Read", "r1"], ["PostToolUse", "Agent", "HUHE91"],
  ["PreToolUse", "Agent", "N8ZaAb"], ["PreToolUse", "Agent", "cagDau"], ["PostToolUse", "Agent", "N8ZaAb"], ["PostToolUse", "Agent", "cagDau"],
];

test("flux enregistré : un stagiaire par sous-tâche ouverte, à chaque instant", () => {
  let s: Interns = {};
  const truth = new Set<string>();
  for (const [i, [event, tool, id]] of RECORDED.entries()) {
    s = reduceInterns(s, hook(event, tool, `toolu_${id}`), i);
    if (tool === "Agent") { if (event === "PreToolUse") truth.add(`toolu_${id}`); else truth.delete(`toolu_${id}`); }
    assert.deepEqual(open(s), [...truth].sort(), `après l'événement ${i}`);
  }
  assert.deepEqual(s, {});
});

test("deux sous-tâches simultanées, fin désordonnée ; refus, autre outil, IA inconnue : aucun stagiaire", () => {
  let s = play([hook("PreToolUse", "Task", "A"), hook("PreToolUse", "Task", "B"), hook("PreToolUse", "Read", "R")]);
  assert.deepEqual(open(s), ["A", "B"]);
  assert.equal(subtasks(s).get("claude"), 2);
  s = play([hook("PostToolUseFailure", "Task", "B"), hook("PostToolUse", "Read", "R")], s);
  assert.deepEqual(open(s), ["A"]);
  s = play([hook("PostToolUse", "Task", "A"), hook("PostToolUse", "Task", "A")], s);
  assert.deepEqual(s, {});
  assert.deepEqual(play([
    hook("PreToolUse", "Task", "D", { decision: "deny" }), hook("PreToolUse", "Task", "X", { agent: undefined }),
    hook("PreToolUse", "Task", "", { toolUseId: undefined }), hook("PreToolUse", "Bash", "Y"),
    // Trame mal formée (forme non vérifiée par la socket ni par l'instantané) : ignorée, sans erreur.
    hook("PreToolUse", "Task", "", { toolUseId: { toString: null } }), hook("PreToolUse", "Task", "Z", { agent: 7 }),
  ]), {});
  assert.equal(internEnds(hook("PostToolUse", "Task", "", { toolUseId: { toString: null } })), null);
  const bad = { type: "cli.state", runId: { toString: null }, state: "ended" } as unknown as ServerEvent;
  assert.equal(internEnds(bad), null);
  const one = play([hook("PreToolUse", "Task", "A")]);
  assert.equal(reduceInterns(one, bad, 0), one);
  // Même sous-tâche annoncée deux fois (instantané puis direct) : un seul stagiaire, à sa première date.
  const twice = play([hook("PreToolUse", "Agent", "A"), hook("PreToolUse", "Agent", "A")]);
  assert.deepEqual(Object.values(twice).map((i) => [i.agent, i.at]), [["claude", 1_000]]);
  // L'id du connecteur donne la clé du personnage.
  assert.equal(Object.values(play([hook("PreToolUse", "Task", "K", { agent: "deepseek_api" })]))[0].agent, "deepseek");
});

test("fin ou arrêt du run, remise à zéro : plus aucun stagiaire du run", () => {
  const two = play([hook("PreToolUse", "Task", "A"), hook("PreToolUse", "Task", "B", { runId: "chat-2" })]);
  const state = (st: string, runId = "chat-1"): ServerEvent => ({ type: "cli.state", runId, state: st }) as ServerEvent;
  assert.deepEqual(open(play([state("working")], two)), ["A", "B"]);
  assert.deepEqual(open(play([state("ended")], two)), ["B"]);
  assert.deepEqual(open(play([state("stopped", "chat-2")], two)), ["A"]);
  assert.deepEqual(reduceInterns(two, { type: "bureau.reset" }, 0), {});
  // Fins vues pendant une relecture : l'instantané ne rouvre ni cette sous-tâche ni ce run.
  assert.equal(internEnds(hook("PostToolUse", "Task", "A")), "chat-1\nA");
  assert.equal(internEnds(state("ended")), "chat-1\n");
  assert.equal(internEnds(hook("PreToolUse", "Task", "A")), null);
  assert.equal(internEnds(state("working")), null);
});

test("postes : les plus anciens d'abord, poste gardé tant qu'il reste libre, le reste en « +n »", () => {
  const i = (key: string, at: number) => ({ key, agent: "claude", at });
  const first = seatInterns([i("b", 2), i("a", 1), i("c", 3)], [1, 4], new Map());
  assert.deepEqual([...first.seats], [["a", 1], ["b", 4]]);
  assert.equal(first.more, 1);
  // « a » finit : « c » prend le poste libéré, « b » ne bouge pas.
  const next = seatInterns([i("b", 2), i("c", 3)], [1, 4], first.seats);
  assert.deepEqual([...next.seats], [["b", 4], ["c", 1]]);
  assert.equal(next.more, 0);
  // Le poste de « b » est repris par son IA : « b » change de poste.
  assert.deepEqual([...seatInterns([i("b", 2)], [0, 1], next.seats).seats], [["b", 0]]);
  assert.deepEqual(seatInterns([], [0], next.seats), { seats: new Map(), more: 0 });
});

test("stagiaire d'un run piloté : le run agentique parent est gardé (vue d'un projet)", () => {
  const s = play([hook("PreToolUse", "Task", "t1", { runId: "agentic-cli", parentRunId: "r1" }), hook("PreToolUse", "Task", "t2")]);
  assert.deepEqual(Object.values(s).map((i) => i.parent), ["r1", undefined]);
});

test("sous-agent lancé en arrière-plan : visible jusqu'à SubagentStop, pas jusqu'à la fin de l'outil", () => {
  const hook = (event: string, toolUseId: string | undefined, extra: object = {}) => ({ type: "cli.hook", runId: "r1", kind: "atelier", agent: "claude", seq: 1, ts: "", event, toolName: "Agent", ...(toolUseId ? { toolUseId } : {}), ...extra }) as never;
  let s = reduceInterns({}, hook("PreToolUse", "a", { decision: "allow" }), 1);
  s = reduceInterns(s, hook("PostToolUse", "a", { background: true }), 2);
  s = reduceInterns(s, hook("PreToolUse", "b", { decision: "allow" }), 3);
  s = reduceInterns(s, hook("PostToolUse", "b", { background: true }), 4);
  assert.equal(Object.keys(s).length, 2, "les deux travaillent encore");
  s = reduceInterns(s, { type: "cli.state", runId: "r1", state: "stopped", agent: "claude" } as never, 4);
  assert.equal(Object.keys(s).length, 2, "la réponse de l'IA est finie, ses sous-agents travaillent encore");
  assert.equal(internEnds(hook("PostToolUse", "a", { background: true })), null);
  s = reduceInterns(s, hook("SubagentStop", undefined), 5);
  assert.deepEqual(Object.keys(s), ["r1\nb"], "le plus ancien est parti");
  s = reduceInterns(s, hook("SubagentStop", undefined), 6);
  assert.deepEqual(s, {});
  assert.deepEqual(reduceInterns(s, hook("SubagentStop", undefined), 7), {}, "un arrêt de trop ne casse rien");
  // Un sous-agent attendu (sans `background`) part toujours à la fin de son outil.
  const t = reduceInterns(reduceInterns({}, hook("PreToolUse", "c", { decision: "allow" }), 1), hook("PostToolUse", "c"), 2);
  assert.deepEqual(t, {});
});
