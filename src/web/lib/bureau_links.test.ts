import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_LINKS, YOU, mentions, reduceLinks, type Known, type Link } from "./bureau_links.ts";
import type { ServerEvent } from "./types.ts";

const KNOWN: Known = {
  agentic: [{ id: "a-gem", goal: "", model: "", status: "running", iterations: 0, toolCalls: 0, updatedAt: null, agentIds: ["gemini"] },
    { id: "a-mission", goal: "", model: "", status: "running", iterations: 0, toolCalls: 0, updatedAt: null, agentIds: ["codex"] }],
  engine: [{ id: "e1", goal: "", status: "executing", phase: "execute", agenticRunId: "a-mission", updatedAt: null, agentIds: ["claude", "codex"] }],
  workflows: [{ id: "w1", title: "", status: "running", steps: [], current: 0, agentIds: ["kimi"] }],
};
/** Rejoue un flux enregistré ; renvoie les liens produits par événement. */
const play = (events: unknown[], known = KNOWN): Link[][] => {
  let memory = EMPTY_LINKS;
  return events.map((e) => { const r = reduceLinks(memory, e as ServerEvent, known); memory = r.memory; return r.links; });
};
const msg = (id: string, author: string, round: number) => ({ type: "message.created", message: { id, conversation_id: "c", role: "assistant", author_id: author, author_name: author, tier: 1, round, content: "", status: "streaming", meta: {}, thinking: null, created_at: "" } });
const phase = (p: string, status: string, agents?: string[]) => ({ type: "engine.phase", runId: "e1", phase: p, status, ...(agents ? { agents } : {}) }), L = (from: string, to: string, kind: Link["kind"]): Link => ({ from, to, kind });

test("deux messages successifs sans lien explicite : aucune enveloppe", () => {
  assert.deepEqual(play([msg("m1", "claude", 1), msg("m2", "codex", 1), msg("m3", "kimi", 2), { type: "message.done", messageId: "m1", status: "done" }]).flat(), []);
});

test("flux enregistré d'une mission : une enveloppe par passage de phase, puis la livraison vers vous", () => {
  const out = play([
    phase("plan", "started"), phase("plan", "done", ["claude", "gemini"]),
    phase("execute", "started", ["codex"]), phase("execute", "done"), phase("verify", "started"),
    phase("review", "started", ["gemini", "codex"]), phase("review", "done"),
    phase("deliver", "started", ["codex"]), phase("deliver", "done"),
  ]);
  assert.deepEqual(out, [[], [], [L("claude", "codex", "relais"), L("gemini", "codex", "relais")], [], [], [L("codex", "gemini", "relais")], [], [L("codex", YOU, "livraison")], []]);
});

test("phase sans IA connue, ou mission ouverte en cours de route : pas de relais deviné", () => {
  assert.deepEqual(play([phase("execute", "started", ["codex"]), phase("review", "started", [])]).flat(), []);
  assert.deepEqual(play([phase("plan", "done", []), phase("execute", "started", ["codex"])]).flat(), [], "plan écarté : rien n'est transmis");
});

test("tour de débat : les liens du serveur, sans boucle sur soi ni forme douteuse", () => {
  const links = [{ from: "claude", to: "codex" }, { from: "codex", to: "claude" }, { from: "kimi", to: "kimi" }, { from: 3, to: "x" }];
  assert.deepEqual(play([{ type: "round.start", round: 2, label: "", links }, { type: "round.start", round: 1, label: "" }]),
    [[L("claude", "codex", "debat"), L("codex", "claude", "debat")], []]);
});

test("demande d'accord : une enveloppe à l'entrée en attente, pas à chaque répétition de l'état", () => {
  const st = (state: string, agent?: string) => ({ type: "cli.state", runId: "chat-1", state, ...(agent ? { agent } : {}) });
  assert.deepEqual(play([st("working", "claude"), st("waiting_permission", "claude"), st("waiting_permission", "claude"), st("working", "claude"), st("waiting_human", "claude"), st("waiting_permission")]),
    [[], [L("claude", YOU, "accord")], [], [], [L("claude", YOU, "accord")], []]);
});

test("runs, missions, workflows : accord à chaque demande émise (même statut = nouvelle confirmation), livraison avec les IA lues", () => {
  const ev = (type: string, id: string, status: string) => (type === "workflow.update" ? { type, workflowId: id, status } : { type, runId: id, status });
  assert.deepEqual(play([
    ev("agentic.run", "a-gem", "needs_confirm"), ev("agentic.run", "a-gem", "needs_confirm"), ev("engine.run", "e1", "awaiting_plan_approval"),
    ev("workflow.update", "w1", "pending_approval"), ev("workflow.update", "w1", "paused"), ev("workflow.update", "w1", "done"), ev("agentic.run", "a-gem", "done"),
    // Run piloté par une mission : sa fin passe à la relecture, ce n'est pas une livraison. Run inconnu : aucune IA.
    ev("agentic.run", "a-mission", "done"), ev("agentic.run", "a-x", "needs_confirm"), ev("engine.run", "e1", "done"), ev("workflow.update", "w1", "running"),
  ]), [[L("gemini", YOU, "accord")], [L("gemini", YOU, "accord")], [L("claude", YOU, "accord"), L("codex", YOU, "accord")], [L("kimi", YOU, "accord")],
    [L("kimi", YOU, "accord")], [L("kimi", YOU, "livraison")], [L("gemini", YOU, "livraison")], [], [], [], []]);
  assert.deepEqual(play([ev("agentic.run", "a-gem", "needs_confirm")], { agentic: null, engine: null, workflows: null }).flat(), [], "relecture pas encore faite");
  assert.deepEqual(play([{ ...ev("workflow.update", "w-new", "pending_approval"), agentIds: ["claude"] }]).flat(), [L("claude", YOU, "accord")], "workflow tout neuf : IA portées par l'événement");
  assert.deepEqual(play([{ ...ev("workflow.update", "w-vite", "planned"), agentIds: ["kimi"] }, ev("workflow.update", "w-vite", "done")]).flat(), [L("kimi", YOU, "livraison")], "fini avant toute relecture");
});

test("mention (mouvement réduit) : courte, groupée par expéditeur ; une IA inconnue n'est pas nommée", () => {
  const name = (id: string): string | null => ({ claude: "Claude", codex: "Codex", kimi: "Kimi", [YOU]: "Vous" } as Record<string, string>)[id] ?? null;
  assert.deepEqual(mentions([L("claude", "codex", "relais")], name), ["Claude passe le relais à Codex"]);
  assert.deepEqual(mentions([L("claude", "codex", "debat"), L("claude", "kimi", "debat"), L("codex", "claude", "debat"), L("x", "claude", "debat")], name),
    ["Claude transmet sa réponse à Codex et Kimi", "Codex transmet sa réponse à Claude"]);
  assert.deepEqual(mentions([L("codex", YOU, "livraison"), L("kimi", YOU, "accord")], name), ["Codex vous livre son travail", "Kimi vous demande votre accord"]);
});
