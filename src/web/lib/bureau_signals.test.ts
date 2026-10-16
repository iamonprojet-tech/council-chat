import assert from "node:assert/strict";
import { test } from "node:test";
import { CHEER_MIN_BUSY_MS, EMPTY_SIGNALS, agentSignals, animated, nextFx, reduceSignals, type Signals } from "./bureau_signals.ts";
import type { AgentView, Task } from "./bureau_state.ts";
import { EMPTY_BUREAU_LIVE, currentAction, reduceBureauLive, type LiveAction, type Verb } from "./bureau_live.ts";
import type { ServerEvent } from "./types.ts";

const task = (id: string, status = "en cours"): Task => ({ id, surface: id.split(":")[0] as Task["surface"], title: "t", status, target: null, steps: [], detail: null, costUsd: null, cancelId: null, at: null });
const agent = (over: Partial<AgentView> = {}): AgentView => ({
  key: "claude", look: "claude", name: "Claude", connectorId: "claude", status: "idle", place: "desk", bubble: "", line: "", tasks: [], resumeAt: null, stale: false, ...over,
});
const act = (verb: Verb, run = "r"): LiveAction => ({ verb, source: "tool", run, at: 0 });
const view = (s: Signals, agents: AgentView[], now: number): Signals => reduceSignals(s, { type: "bureau.view", agents }, now);
const ev = (s: Signals, e: object, now: number): Signals => reduceSignals(s, e as ServerEvent, now);
/** Claude a un outil réellement en cours (`PreToolUse` sans `PostToolUse`) sur le run « r ». */
const TOOL = reduceSignals(EMPTY_SIGNALS, { type: "cli.hook", runId: "r", kind: "chat", agent: "claude", seq: 1, ts: "", event: "PreToolUse", toolName: "Edit" }, 0);
const sig = (a: AgentView, s: Signals = EMPTY_SIGNALS, x?: LiveAction, now = 0) => agentSignals(a, x, s, { agentic: null, engine: null }, now);

test("écran éteint et aucune frappe sans travail réel ; écran réglé sur la famille d'outil", () => {
  assert.equal(sig(agent()).screen, null, "au repos : écran éteint");
  assert.equal(sig(agent({ status: "working", tasks: [task("agentic:r")], stale: true })).screen, null, "sans nouvelles : écran éteint");
  assert.equal(sig(agent({ status: "working", tasks: [task("agentic:r")] })).screen, "doc", "au travail, outil inconnu : écran allumé, sans frappe");
  assert.equal(sig(agent({ status: "working", tasks: [task("workflow:w", "en pause")] })).screen, null, "workflow en pause : écran éteint");
  assert.equal(animated(sig(agent(), { ...EMPTY_SIGNALS, stopped: { claude: ["agentic:r"] } })), false, "arrêt seul : la scène ne s'anime pas");
  for (const v of ["modifier", "commande", "liste"] as const) assert.equal(sig(agent(), TOOL, act(v)).screen, "frappe", v);
  for (const v of ["lire", "fichiers", "web", "savoir"] as const) assert.equal(sig(agent(), TOOL, act(v)).screen, "lecture", v);
  assert.equal(sig(agent(), EMPTY_SIGNALS, { ...act("termine"), source: "state" }).screen, null, "a terminé : écran éteint");
  assert.equal(sig(agent(), TOOL, act("externe")).screen, "doc", "outil réel de famille inconnue : écran allumé, sans frappe");
  assert.equal(sig(agent(), EMPTY_SIGNALS, act("refus")).screen, null, "action refusée : rien ne tourne");
  // Outil fini (`PostToolUse`) : plus de frappe, l'action reste seulement écrite.
  const done = ev(TOOL, { type: "cli.hook", runId: "r", kind: "chat", agent: "claude", seq: 2, ts: "", event: "PostToolUse" }, 1);
  assert.equal(sig(agent(), done, act("modifier")).screen, null);
  assert.equal(sig(agent({ status: "working", tasks: [task("agentic:r")] }), done, act("modifier")).screen, "doc");
  // Outils parallèles d'une même CLI : la fin du premier ne coupe pas la frappe du second.
  const hook = (event: string, toolUseId: string) => ({ type: "cli.hook", runId: "p", kind: "chat", agent: "claude", seq: 1, ts: "", event, toolUseId });
  const two = ev(ev(EMPTY_SIGNALS, hook("PreToolUse", "t1"), 0), hook("PreToolUse", "t2"), 0);
  assert.equal(sig(agent(), ev(two, hook("PostToolUse", "t1"), 1), { ...act("modifier", "p"), toolUseId: "t2" }).screen, "frappe");
  assert.equal(sig(agent(), ev(ev(two, hook("PostToolUse", "t1"), 1), hook("PostToolUse", "t2"), 2), { ...act("modifier", "p"), toolUseId: "t2" }).screen, null);
  // Trame mal formée (identifiants non textuels) : ignorée, sans erreur.
  const bad = { type: "agentic.tool", runId: "x", agentIds: [null], fnName: "f", phase: "start", at: "" };
  assert.equal(ev(EMPTY_SIGNALS, bad, 0), EMPTY_SIGNALS);
  // Attente ou fin reçue en direct : écran éteint tout de suite, même si la relecture dit encore « au travail ».
  for (const v of ["feuvert", "question", "termine"] as const) assert.equal(sig(agent({ status: "working", tasks: [task("agentic:r")] }), TOOL, { ...act(v), source: "state" }).screen, null, v);
});

test("glyphes : attente d'accord, garde-fou, rangement de la mémoire", () => {
  assert.equal(sig(agent({ status: "waiting" })).glyph, "attente");
  assert.equal(sig(agent(), EMPTY_SIGNALS, act("feuvert")).glyph, "attente");
  assert.equal(sig(agent(), EMPTY_SIGNALS, act("memoire")).glyph, "rangement");
  assert.equal(sig(agent()).glyph, null);
  const a = agent({ status: "working", tasks: [task("agentic:r1")] });
  let s = ev(EMPTY_SIGNALS, { type: "run.guard", surface: "agentic", runId: "r1", level: "constrained", reason: null }, 0);
  assert.equal(sig(a, s).glyph, "freine");
  assert.equal(sig(a, ev(s, { type: "run.guard", surface: "agentic", runId: "r1", level: "stopped", reason: null }, 0)).glyph, "arret");
  assert.equal(sig(agent(), s).glyph, null, "garde d'un run qui n'est pas le sien");
  s = ev(s, { type: "run.guard", surface: "agentic", runId: "r1", level: "healthy", reason: null }, 0);
  assert.equal(sig(a, s).glyph, null);
  // Palier relu avec les runs actifs (ouverture, reconnexion) ; un événement plus récent l'emporte.
  const run = { id: "r1", goal: "", model: "", status: "running", iterations: 0, toolCalls: 0, updatedAt: null, agentIds: [], guard: "constrained" };
  assert.equal(agentSignals(a, undefined, EMPTY_SIGNALS, { agentic: [run], engine: null }, 0).glyph, "freine");
  assert.equal(agentSignals(a, undefined, s, { agentic: [run], engine: null }, 0).glyph, null);
  assert.deepEqual(reduceSignals(s, { type: "bureau.reset" }, 0).guards, {}, "reconnexion : les runs relus font foi");
  // Run agentique piloté par une mission : sa garde ne vaut que pour les IA de ce run, pas pour les relecteurs.
  const m = agent({ status: "working", tasks: [task("engine:e1")] });
  s = ev(EMPTY_SIGNALS, { type: "run.guard", surface: "agentic", runId: "a9", level: "stopped", reason: null }, 0);
  const runs = { agentic: [{ ...run, id: "a9", guard: undefined, agentIds: ["claude"] }], engine: [{ id: "e1", goal: "", status: "executing", phase: null, agenticRunId: "a9", updatedAt: null, agentIds: ["claude", "kimi"] }] };
  assert.equal(agentSignals(m, undefined, s, runs, 0).glyph, "arret");
  assert.equal(agentSignals({ ...m, key: "kimi", connectorId: "kimi" }, undefined, s, runs, 0).glyph, null);
  // Arrêt par le garde-fou : dit encore après la fin du run (la tâche quitte la relecture), écran éteint ;
  // effacé quand l'IA reprend un autre travail.
  const live = view(ev(EMPTY_SIGNALS, { type: "run.guard", surface: "agentic", runId: "r1", level: "stopped", reason: null }, 0), [a], 0);
  assert.deepEqual([sig(a, live).glyph, sig(a, live).screen], ["arret", null]);
  // Le Bureau retient l'arrêt montré (`bureau.stopped`) avec le seul run arrêté ; un run parallèle n'est pas masqué.
  assert.deepEqual(sig(agent({ status: "working", tasks: [task("agentic:r1"), task("agentic:r2")] }), live).halted, ["agentic:r1"], "seul le run arrêté est retenu");
  const stop = reduceSignals(live, { type: "bureau.stopped", key: "claude", tasks: ["agentic:r1"] }, 0);
  assert.equal(sig(agent(), view(stop, [agent({ status: "working", tasks: [task("agentic:r2")] })], 500)).glyph, null);
  const gone = view(stop, [agent()], 1_000);
  assert.equal(sig(agent(), gone).glyph, "arret");
  assert.equal(sig(agent(), view(gone, [agent({ status: "working", tasks: [task("agentic:r2")] })], 2_000)).glyph, null);
  // Un vrai travail hors du run arrêté (outil d'un chat, réponse) efface aussi l'arrêt retenu, sans attendre la relecture.
  const edit = ev(gone, { type: "cli.hook", runId: "chat-1", kind: "chat", agent: "claude", seq: 1, ts: "", event: "PreToolUse", toolName: "Edit" }, 2_000);
  assert.deepEqual([sig(agent(), edit, act("modifier", "chat-1")).glyph, sig(agent(), edit, act("modifier", "chat-1")).screen], [null, "frappe"]);
  const msg = { id: "m", conversation_id: "c", role: "assistant", author_id: "claude", status: "streaming" };
  assert.equal(sig(agent(), ev(gone, { type: "message.created", message: msg }, 2_000)).glyph, null);
});

test("acclamation seulement après ≥ 60 s de vrai travail qui passe à « fini » ; sinon étincelle ; jamais sur un échec", () => {
  const a = agent({ status: "working", tasks: [task("agentic:r1")] });
  const t0 = 1_000_000;
  const s = view(EMPTY_SIGNALS, [a], t0);
  assert.equal(view(s, [a], t0 + 30_000), s, "même travail : rien ne change");
  const long = ev(view(s, [a], t0 + CHEER_MIN_BUSY_MS), { type: "agentic.run", runId: "r1", status: "done" }, t0 + CHEER_MIN_BUSY_MS);
  assert.equal(sig(agent(), long, undefined, t0 + CHEER_MIN_BUSY_MS + 100).cheer, t0 + CHEER_MIN_BUSY_MS);
  assert.equal(sig(agent(), long, undefined, t0 + CHEER_MIN_BUSY_MS + 1_700).cheer, null, "1,6 s puis plus rien");
  const short = ev(s, { type: "agentic.run", runId: "r1", status: "done" }, t0 + 59_000);
  // Fini en direct, relecture encore « en cours » : pas de nouveau compte, pas de seconde fête.
  const again = ev(view(short, [a], t0 + 59_500), { type: "agentic.run", runId: "r1", status: "done" }, t0 + 200_000);
  assert.equal(again.fx.claude.at, t0 + 59_000);
  assert.equal(sig(agent(), short, undefined, t0 + 59_100).cheer, null);
  assert.equal(sig(agent(), short, undefined, t0 + 59_100).glyph, "etincelle");
  assert.equal(nextFx(short, t0 + 59_100), 801);
  assert.deepEqual(ev(s, { type: "agentic.run", runId: "r1", status: "error" }, t0 + 90_000).fx, {}, "échec : aucune fête");
  // Pause reçue en direct (relecture en retard) : le compte s'arrête aussitôt.
  // La relecture encore « en cours » ne relance pas le compte ; la reprise en direct, si.
  const held = view(ev(s, { type: "agentic.run", runId: "r1", status: "needs_confirm" }, t0 + 40_000), [a], t0 + 41_000);
  assert.equal(sig(agent(), ev(held, { type: "agentic.run", runId: "r1", status: "done" }, t0 + 100_000), undefined, t0 + 100_100).glyph, null, "en pause : ni fête ni étincelle");
  const resumed = view(ev(held, { type: "agentic.run", runId: "r1", status: "running" }, t0 + 50_000), [a], t0 + 50_000);
  assert.equal(sig(agent(), ev(resumed, { type: "agentic.run", runId: "r1", status: "done" }, t0 + 100_000), undefined, t0 + 100_100).glyph, "etincelle");
  // Une attente d'accord interrompt le travail : le compte repart de la reprise.
  const paused = view(view(s, [agent({ status: "waiting", tasks: [task("agentic:r1", "attend votre accord")] })], t0 + 40_000), [a], t0 + 50_000);
  const after = ev(paused, { type: "agentic.run", runId: "r1", status: "done" }, t0 + 100_000);
  assert.equal(sig(agent(), after, undefined, t0 + 100_100).cheer, null);
  // Mission et workflow : leur propre fin.
  // Une IA arrivée en cours de mission (relecteur) compte depuis son arrivée.
  const late = view(view(EMPTY_SIGNALS, [agent({ tasks: [task("engine:e9")] })], 0), [agent({ tasks: [task("engine:e9")] }), agent({ key: "kimi", tasks: [task("engine:e9")] })], 50_000);
  assert.deepEqual(ev(late, { type: "engine.run", runId: "e9", status: "done" }, 70_000).fx, { claude: { kind: "cheer", at: 70_000, projects: [] }, kimi: { kind: "spark", at: 70_000, projects: [] } });
  const e = view(EMPTY_SIGNALS, [agent({ tasks: [task("engine:e1")] }), agent({ key: "kimi", tasks: [task("workflow:w1")] })], 0);
  const done = ev(ev(e, { type: "engine.run", runId: "e1", status: "done" }, 61_000), { type: "workflow.update", workflowId: "w1", status: "done" }, 61_000);
  assert.deepEqual(Object.keys(done.fx).sort(), ["claude", "kimi"]);
  // Reconnexion : des événements ont pu être perdus, le travail observé repart de zéro.
  const back = view(reduceSignals(s, { type: "bureau.reset" }, t0 + 30_000), [a], t0 + 30_000);
  assert.equal(sig(agent(), ev(back, { type: "agentic.run", runId: "r1", status: "done" }, t0 + 61_000), undefined, t0 + 61_100).cheer, null);
});

test("arrêt par le garde-fou : retenu avec son projet, visible dans ce projet et dans « Tous », absent d'un autre projet", () => {
  const stop = reduceSignals(EMPTY_SIGNALS, { type: "bureau.stopped", key: "claude", tasks: ["agentic:r1"], projects: ["A"] }, 0);
  const at = (project: string | null) => agentSignals(agent(), undefined, stop, { agentic: null, engine: null }, 0, project);
  assert.equal(at("A").glyph, "arret", "projet A, après la fin du run");
  assert.equal(at(null).glyph, "arret", "vue globale");
  assert.equal(at("B").glyph, null, "projet B : l'IA y est au repos");
  assert.equal(at("B").screen, null);
  // Un arrêt sans projet connu ne se montre que dans la vue globale ; une reconnexion le garde avec son projet.
  const orphan = reduceSignals(EMPTY_SIGNALS, { type: "bureau.stopped", key: "claude", tasks: ["agentic:r2"], projects: [] }, 0);
  assert.equal(agentSignals(agent(), undefined, orphan, { agentic: null, engine: null }, 0, "A").glyph, null);
  assert.equal(agentSignals(agent(), undefined, orphan, { agentic: null, engine: null }, 0, null).glyph, "arret");
  const again = reduceSignals(stop, { type: "bureau.reset" }, 1);
  assert.equal(agentSignals(agent(), undefined, again, { agentic: null, engine: null }, 1, "B").glyph, null);
  assert.equal(agentSignals(agent(), undefined, again, { agentic: null, engine: null }, 1, "A").glyph, "arret");
});

test("écran : un outil ouvert dans un autre run de l'IA n'anime pas l'action montrée d'un run fini", () => {
  const open = (runId: string, event: string) => ({ type: "cli.hook", runId, kind: "chat", agent: "claude", seq: 1, ts: "", event, toolName: "Bash", toolUseId: "t" });
  // Lecture finie dans A (PostToolUse), commande qui démarre dans B : l'action montrée est celle de A.
  let s = ev(EMPTY_SIGNALS, open("A", "PreToolUse"), 0);
  s = ev(s, open("A", "PostToolUse"), 1);
  s = ev(s, open("B", "PreToolUse"), 2);
  const fromA: LiveAction = { verb: "lire", source: "tool", run: "A", toolUseId: "t", at: 0 };
  assert.equal(sig(agent(), s, fromA).screen, null, "A est finie : écran éteint");
  assert.equal(sig(agent(), s, { ...fromA, run: "B", verb: "commande" }).screen, "frappe", "l'action du run B, elle, tape");
});

test("fin de travail : l'effet (étincelle, acclamation) garde le projet de sa tâche et ne se montre pas dans un autre projet", () => {
  const A = agent({ status: "working", tasks: [{ ...task("agentic:r1"), projects: ["A"] }] });
  let s = view(EMPTY_SIGNALS, [A], 0);
  s = ev(s, { type: "agentic.run", runId: "r1", status: "done" }, CHEER_MIN_BUSY_MS + 1);
  const at = (project: string | null) => agentSignals(agent(), undefined, s, { agentic: null, engine: null }, CHEER_MIN_BUSY_MS + 2, project);
  assert.notEqual(at("A").cheer, null, "projet A");
  assert.notEqual(at(null).cheer, null, "vue globale");
  assert.equal(at("B").cheer, null, "projet B : rien");
  // Étincelle (travail de moins de 60 s) : même règle.
  let t = view(EMPTY_SIGNALS, [A], 0);
  t = ev(t, { type: "agentic.run", runId: "r1", status: "done" }, 1_000);
  assert.equal(agentSignals(agent(), undefined, t, { agentic: null, engine: null }, 1_001, "A").glyph, "etincelle");
  assert.equal(agentSignals(agent(), undefined, t, { agentic: null, engine: null }, 1_001, "B").glyph, null);
});

test("outils parallèles du même run : une commande finie ne tape pas pour une lecture encore ouverte", () => {
  let live = EMPTY_BUREAU_LIVE, signals = EMPTY_SIGNALS;
  const events = [
    { event: "PreToolUse", toolName: "Read", toolUseId: "A" },
    { event: "PreToolUse", toolName: "Bash", toolUseId: "B" },
    { event: "PostToolUse", toolName: "Bash", toolUseId: "B" },
  ] as const;
  events.forEach((e, i) => {
    const event = { ...e, type: "cli.hook", runId: "r", kind: "chat", agent: "claude", seq: i, ts: "" } as const;
    live = reduceBureauLive(live, event, i * 2000);
    signals = reduceSignals(signals, event, i * 2000);
  });
  assert.ok(signals.tools["claude|r|A"]);
  assert.equal(sig(agent(), signals, currentAction(live, "claude", 4000) ?? undefined).screen, null);
});

test("un enfant de mission terminé ne fête pas une livraison avant vérification", () => {
  const s = view(EMPTY_SIGNALS, [agent({ status: "working", tasks: [task("agentic:fix")] })], 0);
  const ended = ev(s, { type: "agentic.run", runId: "fix", status: "done", missionId: "mission" }, 61_000);
  assert.deepEqual(ended.fx, {});
  assert.deepEqual(ended.busy, {});
  assert.equal(ended.held["agentic:fix"], true);
});
