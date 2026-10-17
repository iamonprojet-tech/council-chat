import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_LINKS, YOU, linkKey, linkScope, linkVisible, mentions, rememberKnown, reduceLinks, type Known, type Link } from "./bureau_links.ts";
import { parseAgentic } from "./bureau_state.ts";
import { prints } from "./office_scene.ts";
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

test("personnage regroupant plusieurs connecteurs : `claude_api` se résout sur le personnage `claude`, jamais vers lui-même", () => {
  assert.equal(linkKey("claude_api"), "claude");
  assert.equal(linkKey("claude"), "claude");
  assert.equal(linkKey("autre"), "autre");
  assert.equal(linkKey(YOU), YOU);
  // Les mentions nomment le personnage par la même clé ; un lien entre deux connecteurs d'un même personnage n'a pas de sens.
  const name = (id: string): string | null => ({ claude: "Claude", codex: "Codex", [YOU]: "Vous" } as Record<string, string>)[linkKey(id)] ?? null;
  assert.deepEqual(mentions([L("claude_api", YOU, "livraison"), L("claude_api", "codex", "relais"), L("claude_api", "claude", "relais")], name),
    ["Claude vous livre son travail", "Claude passe le relais à Codex"]);
});

test("liens et projets : un lien suit le projet de son run ; projet inconnu = vue « Tous » seulement", () => {
  const known: Known = { ...KNOWN,
    agentic: [{ ...KNOWN.agentic?.[0] as NonNullable<Known["agentic"]>[number], projectId: "A" }, { ...KNOWN.agentic?.[1] as NonNullable<Known["agentic"]>[number] }],
    engine: [{ ...KNOWN.engine?.[0] as NonNullable<Known["engine"]>[number], projectId: "A" }],
    workflows: [{ ...KNOWN.workflows?.[0] as NonNullable<Known["workflows"]>[number], projectIds: ["A", "C"] }] };
  const scopes = {
    agentic: linkScope({ type: "agentic.run", runId: "a-gem", status: "done" } as ServerEvent),
    engine: linkScope({ type: "engine.phase", runId: "e1", phase: "deliver", status: "started" } as ServerEvent),
    workflow: linkScope({ type: "workflow.update", workflowId: "w1", status: "done" } as ServerEvent),
    piloted: linkScope({ type: "cli.state", runId: "chat-1", state: "waiting_human", agent: "claude", parentRunId: "a-gem" } as ServerEvent),
    sansProjet: linkScope({ type: "agentic.run", runId: "a-mission", status: "done" } as ServerEvent),
    debat: linkScope({ type: "round.start", round: 1, label: "" } as ServerEvent),
    chat: linkScope({ type: "cli.state", runId: "chat-1", state: "waiting_human", agent: "claude" } as ServerEvent),
  };
  assert.equal(scopes.debat, null);
  assert.equal(scopes.chat, null);
  for (const k of ["agentic", "engine", "workflow", "piloted"] as const) {
    assert.equal(linkVisible(scopes[k], known, null), true, `${k} : vue Tous`);
    assert.equal(linkVisible(scopes[k], known, "A"), true, `${k} : projet A`);
    assert.equal(linkVisible(scopes[k], known, "B"), false, `${k} : projet B n'affiche rien`);
  }
  assert.equal(linkVisible(scopes.workflow, known, "C"), true);
  for (const k of ["sansProjet", "debat", "chat"] as const) {
    assert.equal(linkVisible(scopes[k], known, null), true, `${k} : vue Tous`);
    assert.equal(linkVisible(scopes[k], known, "A"), false, `${k} : projet inconnu absent d'un projet`);
  }
  assert.equal(linkVisible(scopes.agentic, { agentic: null, engine: null, workflows: null }, "A"), false, "relecture pas faite : pas de projet connu");
});

test("relectures cumulées : un run retiré des listes actives reste connu, une liste non lue ne vide rien", () => {
  const run = (id: string, projectId: string) => ({ ...(KNOWN.agentic as NonNullable<Known["agentic"]>)[0], id, projectId });
  const first = rememberKnown({ agentic: null, engine: null, workflows: null }, { agentic: [run("a", "A"), run("b", "B")], engine: null, workflows: null });
  const next = rememberKnown(first, { agentic: [run("b", "B2")], engine: [], workflows: null });
  assert.deepEqual(next.agentic?.map((r) => [r.id, r.projectId]), [["a", "A"], ["b", "B2"]]);
  assert.deepEqual(next.engine, []);
  assert.equal(next.workflows, null);
  assert.equal(rememberKnown(next, { agentic: null, engine: null, workflows: null }).agentic?.length, 2);
});

test("mémoire des livraisons : la limite d'historique ne chasse aucun run encore actif", () => {
  const row = KNOWN.agentic![0];
  const active = Array.from({ length: 201 }, (_, i) => ({ ...row, id: `r${i}` }));
  const now = { agentic: active, engine: [], workflows: [] };
  const known = rememberKnown({ agentic: [], engine: [], workflows: [] }, now);
  assert.equal(known.agentic?.length, 201);
  const next = rememberKnown(known, { ...now, agentic: [active[0], { ...row, id: "new" }] });
  assert.ok(next.agentic?.some(r => r.id === "r0"));
});

 test("une auto-correction de mission ne livre pas avant sa vérification", () => {
  const known = { ...KNOWN, agentic: parseAgentic({ runs: [{ id: "fix", status: "running", conversation_id: "engine:e1", agent_ids: ["codex"] }] }) };
  const e = { type: "agentic.run", runId: "fix", status: "done" } as const;
  assert.deepEqual(reduceLinks(EMPTY_LINKS, e, known).links, []);
  assert.equal(prints(e, known, null), false);
 });

test("la fin d'un enfant encore inconnu ne déclenche pas l'imprimante", () => {
  const e = { type: "agentic.run", runId: "quick-fix", status: "done", missionId: "e1" } as const;
  assert.equal(prints(e, KNOWN, null), false);
});

test("un fichier de discussion livré produit un signal réel, pas un simple texte", () => {
  const done = { type: "message.done", messageId: "rapport", status: "done", meta: { atelier_delivery: { agent: "claude", files: 2 } } };
  assert.deepEqual(play([done, done]), [[L("claude", YOU, "livraison"), L("claude", YOU, "livraison")], []]);
  assert.deepEqual(play([{ ...done, status: "error" }, { ...done, meta: { atelier_delivery: { agent: "claude", files: 0 } } }]).flat(), []);
});
