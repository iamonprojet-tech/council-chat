import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPTY_LIVE, FORGET_MS, STALE_MS, activeProject, bindConvProject, deriveBureau, mergeConvProjects, unknownConversation, liveMessages, missingRuns, parseAgenticOne, recentConversations, parisTime, parseAgentic, parseConnectors, parseConvProjects, parseDay, parseEngine,
  parseProjects, parseQuota, parseQuotas, parseWorkflows, reduceLive, shortTitle, type LiveState, type Sources,
} from "./bureau_state.ts";
import type { Message, ServerEvent } from "./types.ts";

const NOW = Date.parse("2026-10-15T08:00:00Z");
const conn = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, displayName: name, enabled: true, request_ready: true, health: { ok: true }, ...extra,
});
const base = (over: Partial<Sources> = {}): Sources => ({
  connectors: parseConnectors({ connectors: [conn("claude", "Claude"), conn("codex", "Codex"), conn("gemini", "Gemini")] }),
  agentic: [], engine: [], workflows: [], day: { ids: [], total: 0 }, quotas: [], live: EMPTY_LIVE, now: NOW, ...over,
});
const msg = (id: string, conv: string, author: string, round: number, status: Message["status"] = "streaming"): ServerEvent => ({
  type: "message.created",
  message: { id, conversation_id: conv, role: "assistant", author_id: author, author_name: author, tier: 1, round, content: "", status, meta: {}, thinking: null, created_at: "" } as unknown as Message,
});

test("réponses inexploitables : null, jamais une liste inventée", () => {
  for (const parse of [parseConnectors, parseAgentic, parseEngine, parseWorkflows, parseQuotas]) {
    assert.equal(parse(null), null);
    assert.equal(parse({ error: "x" }), null);
  }
  assert.equal(parseDay({ ok: false }), null);
  assert.equal(parseDay({ ok: true, to_validate: { items: [], total: "2" } }), null);
  assert.deepEqual(parseDay({ ok: true, to_validate: { items: [{ id: "a" }, { id: 3 }, null], total: 2 } }), { ids: ["a"], total: 2 });
  assert.equal(parseQuota({ id: 3 }), null);
  assert.deepEqual(parseConnectors({ connectors: [{ id: "x" }, { nope: 1 }, "z"] }), [{ id: "x", name: "x", enabled: false, ready: false, checked: false, cooldownUntil: null }]);
  assert.deepEqual(parseAgentic({ runs: [{ id: "r", status: "running" }] }), [{ id: "r", goal: "", model: "", status: "running", iterations: 0, toolCalls: 0, updatedAt: null, cost: null, agentIds: [] }]);
  assert.deepEqual(parseAgentic({ runs: [{ id: "r", status: "running", agent_ids: ["kimi", 3, "codex"] }] })?.[0].agentIds, ["kimi", "codex"]);
  assert.deepEqual(parseEngine({ runs: [{ id: "e", status: "executing", phase: "verify", agentic_run_id: "r", updated_at: "2026-10-15T08:00:00Z" }] }), [{ id: "e", goal: "", status: "executing", phase: "verify", agenticRunId: "r", updatedAt: NOW, cost: null, agentIds: [] }]);
  assert.deepEqual(parseWorkflows({ workflows: [{ id: "w", status: "running", goal: "But", dag: [{ description: "Chercher" }, { tool_id: "slack.post" }, {}], current_step: 1, cost_usd: 0.02, cost_kind: "real" }] }),
    [{ id: "w", title: "But", status: "running", steps: ["Chercher", "slack.post", "étape"], current: 1, cost: { usd: 0.02, estimated: false }, agentIds: [] }]);
  // 0 par défaut sans nature : non mesuré, pas « 0,00 $ ».
  assert.equal(parseWorkflows({ workflows: [{ id: "w", status: "running", cost_usd: 0, cost_kind: null }] })?.[0].cost, null);
  assert.deepEqual(parseAgentic({ runs: [{ id: "r", status: "running", cost_usd: 0.1, cost_kind: "estimated" }] })?.[0].cost, { usd: 0.1, estimated: true });
  assert.deepEqual(parseWorkflows({ workflows: [{ id: "w", status: "running", title: "T" }] })?.[0].steps, []);
  assert.deepEqual(parseQuotas({ providers: [{ id: "codex", windows: [{ used_pct: 100, resets_at: "2026-10-15T09:30:00Z" }, { used_pct: 40 }] }, { id: 1 }] }),
    [{ id: "codex", full: true, resetsAt: Date.parse("2026-10-15T09:30:00Z") }]);
  assert.deepEqual(parseQuota({ id: "x", windows: [{ used_pct: 100 }] }), { id: "x", full: true, resetsAt: null });
});

test("IA d'un travail : celles enregistrées par le serveur, jamais déduites du modèle", () => {
  const v = deriveBureau(base({ agentic: [{ id: "old", goal: "Ancien run", model: "opus", agentIds: [], status: "running", iterations: 0, toolCalls: 0, updatedAt: NOW }] }));
  assert.deepEqual(v.unattributed.map((t) => t.id), ["agentic:old"]);
  assert.equal(v.agents.find((a) => a.key === "claude")!.status, "idle");
});

test("plusieurs IA : le travail apparaît chez chacune, compté une seule fois", () => {
  const v = deriveBureau(base({
    connectors: parseConnectors({ connectors: [conn("claude", "Claude"), conn("gemini", "Gemini"), conn("grok_api", "Grok (API)", { enabled: false })] }),
    engine: [{ id: "e", goal: "Plan", status: "awaiting_plan_approval", phase: "plan", agenticRunId: null, updatedAt: NOW, agentIds: ["gemini", "claude", "grok_api"] }],
    day: { ids: ["engine_plan:e"], total: 1 },
  }));
  for (const key of ["claude", "gemini"]) {
    const a = v.agents.find((x) => x.key === key)!;
    assert.deepEqual([a.status, a.tasks.map((t) => t.id)], ["waiting", ["engine:e"]], key);
  }
  assert.deepEqual(v.unattributed, [], "IA absente : pas de double affichage");
  assert.equal(v.pendingOther, 0);
});

test("mission à plusieurs IA dont le run attend : seule l'IA du run attend l'accord", () => {
  const v = deriveBureau(base({
    agentic: [{ id: "a", goal: "", model: "openai/gpt-5", agentIds: ["codex"], status: "needs_confirm", iterations: 0, toolCalls: 0, updatedAt: NOW }],
    engine: [{ id: "e", goal: "Migrer", status: "executing", phase: "execute", agenticRunId: "a", updatedAt: NOW, agentIds: ["claude", "gemini", "codex"] }],
  }));
  const st = (key: string) => v.agents.find((x) => x.key === key)!;
  assert.equal(st("codex").status, "waiting");
  for (const key of ["claude", "gemini"]) assert.deepEqual([st(key).status, st(key).tasks.map((t) => [t.id, t.status])], ["working", [["engine:e", "en cours"]]], key);
  assert.deepEqual(st("codex").tasks.map((t) => t.status), ["attend votre accord"]);
  assert.equal(v.pendingOther, 0);
});

test("IA du run absente de la mission (écriture partielle) : jamais en attente sans le travail", () => {
  const v = deriveBureau(base({
    agentic: [{ id: "a", goal: "", model: "openai/gpt-5", agentIds: ["codex"], status: "needs_confirm", iterations: 0, toolCalls: 0, updatedAt: NOW }],
    engine: [{ id: "e", goal: "Migrer", status: "executing", phase: "execute", agenticRunId: "a", updatedAt: NOW, agentIds: ["claude"] }],
  }));
  assert.deepEqual(v.agents.map((a) => [a.key, a.status, a.tasks.length]), [["claude", "working", 1], ["codex", "idle", 0], ["gemini", "idle", 0]]);
});

test("IA qui attend : sa ligne cite le travail qui attend, pas un travail en pause", () => {
  const v = deriveBureau(base({ workflows: [
    { id: "w1", title: "Veille", status: "paused", steps: [], current: 0, agentIds: ["kimi"] },
    { id: "w2", title: "Proposition", status: "pending_approval", steps: [], current: 0, agentIds: ["kimi"] },
  ], connectors: parseConnectors({ connectors: [conn("kimi", "Kimi")] }) }));
  assert.deepEqual([v.agents[0].status, v.agents[0].line], ["waiting", "Proposition : attend votre accord"]);
});

test("GLM sans personnage : son travail sur sa ligne, sans dessin", () => {
  const v = deriveBureau(base({
    connectors: parseConnectors({ connectors: [conn("glm_api", "GLM")] }),
    workflows: [{ id: "w", title: "Prop", status: "pending_approval", steps: [], current: 0, agentIds: ["glm_api"] }],
  }));
  const glm = v.agents[0];
  assert.deepEqual([glm.key, glm.look, glm.status, glm.tasks.map((t) => t.id)], ["glm_api", null, "waiting", ["workflow:w"]]);
});

test("au poste qui tape : une tâche en cours ; bulle = titre court", () => {
  const v = deriveBureau(base({ agentic: [{ id: "r1", goal: "Rédiger le devis Perrin pour la salle de bain du premier étage", model: "opus", agentIds: ["claude"], status: "running", iterations: 1, toolCalls: 2, updatedAt: NOW }] }));
  const claude = v.agents.find((a) => a.key === "claude")!;
  assert.equal(claude.status, "working");
  assert.equal(claude.place, "desk");
  assert.equal(claude.bubble, "Rédiger le devis Perrin pou…");
  assert.equal(claude.tasks[0].detail, "1 itération, 2 appels d'outils");
  assert.deepEqual(claude.tasks[0].target, { nav: "agentic-runs" });
  assert.equal(v.agents.find((a) => a.key === "codex")!.status, "idle");
  assert.equal(v.agents.find((a) => a.key === "codex")!.bubble, "au repos");
  assert.equal(v.agents.find((a) => a.key === "codex")!.line, "Au repos, prête pour une demande");
});

test("à la porte du chef : une demande à valider vient d'elle", () => {
  const v = deriveBureau(base({
    agentic: [{ id: "r2", goal: "Trier les e-mails", model: "google/gemini-2.5-pro", agentIds: ["gemini"], status: "needs_confirm", iterations: 2, toolCalls: 3, updatedAt: NOW }],
    day: { ids: ["agentic_run:r2", "question:q1"], total: 2 },
  }));
  const g = v.agents[0];
  assert.equal(g.key, "gemini");
  assert.equal(g.status, "waiting");
  assert.equal(g.place, "waiting");
  assert.equal(g.bubble, "en attente de votre accord");
  assert.equal(g.line, "Trier les e-mails : attend votre accord");
  assert.equal(v.pendingTotal, 2);
  assert.equal(v.pendingOther, 1, "la question n'est rattachée à aucune IA");
});

test("cuisine : limite du fournisseur ou quota épuisé, avec l'heure de reprise si connue", () => {
  const until = Date.parse("2026-10-15T08:40:00Z");
  const v = deriveBureau(base({
    connectors: parseConnectors({ connectors: [
      conn("deepseek_api", "DeepSeek (API)", { request_ready: false, health: { failed: true, cooldownUntil: until } }),
      conn("codex", "Codex"), conn("gemini", "Gemini"),
    ] }),
    quotas: [{ id: "codex", full: true, resetsAt: null }],
    live: { ...EMPTY_LIVE, quotas: { gemini: { id: "gemini", full: true, resetsAt: Date.parse("2026-10-15T16:20:00Z") } } },
  }));
  const ds = v.agents.find((a) => a.key === "deepseek")!;
  assert.equal(ds.name, "DeepSeek");
  assert.equal(ds.place, "kitchen");
  assert.equal(ds.bubble, "en pause, reprise à 10 h 40");
  assert.equal(ds.resumeAt, until);
  const cx = v.agents.find((a) => a.key === "codex")!;
  assert.equal(cx.bubble, "en pause : limite atteinte");
  assert.equal(cx.line, "Limite atteinte, heure de reprise inconnue");
  assert.equal(v.agents.find((a) => a.key === "gemini")!.bubble, "en pause, reprise à 18 h 20");
});

test("non connectée : absente de la scène, listée à part ; sans vérification : état inconnu", () => {
  const v = deriveBureau(base({ connectors: parseConnectors({ connectors: [
    conn("grok_api", "Grok (API)", { enabled: false }), conn("kimi", "Kimi", { request_ready: false, health: { needsLogin: true } }),
    conn("glm_api", "GLM", { health: null, request_ready: false }), conn("claude", "Claude"), conn("claude", "Claude"),
  ] }) }));
  assert.deepEqual(v.offline.map((o) => o.id), ["grok", "kimi"]);
  assert.equal(v.offline[0].name, "Grok");
  const glm = v.agents.find((a) => a.key === "glm_api")!;
  assert.equal(glm.look, null);
  assert.equal(glm.status, "unknown");
  assert.equal(glm.bubble, "état inconnu");
  assert.equal(v.agents.filter((a) => a.key === "claude").length, 1);
  // Une source de travaux illisible : on ne prétend pas qu'une IA est disponible.
  assert.equal(deriveBureau(base({ agentic: null })).agents[0].status, "unknown");
  assert.deepEqual(deriveBureau(base({ connectors: null })).agents, []);
  assert.equal(deriveBureau(base({ connectors: null })).known, false);
  assert.equal(deriveBureau(base()).known, true);
});

test("missions : IA enregistrées, étapes du moteur ; sinon sans IA identifiée", () => {
  const v = deriveBureau(base({
    agentic: [{ id: "a1", goal: "", model: "openai/gpt-5", agentIds: ["codex"], status: "done", iterations: 0, toolCalls: 0, updatedAt: NOW }],
    engine: [
      { id: "e1", goal: "Corriger verify_identity", status: "executing", phase: "verify", agenticRunId: "a1", updatedAt: NOW, agentIds: ["codex"] },
      { id: "e2", goal: "", status: "planning", phase: null, agenticRunId: null, updatedAt: NOW, cost: { usd: 0.3, estimated: true }, agentIds: [] },
      { id: "e3", goal: "Plan", status: "awaiting_plan_approval", phase: "plan", agenticRunId: "a1", updatedAt: NOW, agentIds: ["codex"] },
      { id: "e4", goal: "Fini", status: "done", phase: null, agenticRunId: null, updatedAt: NOW, agentIds: [] },
    ],
  }));
  const codex = v.agents.find((a) => a.key === "codex")!;
  assert.equal(codex.status, "waiting");
  assert.equal(codex.line, "Plan : attend votre accord");
  const exec = codex.tasks.find((t) => t.id === "engine:e1")!;
  assert.deepEqual(exec.steps.map((s) => s.state), ["done", "done", "now", "todo", "todo"]);
  assert.deepEqual(v.unattributed.map((t) => [t.id, t.title, t.steps.length]), [["engine:e2", "Mission", 0]]);
  assert.deepEqual([v.unattributed[0].costUsd, v.unattributed[0].costEstimated, exec.costUsd], [0.3, true, null]);
});

test("workflows : sans IA identifiée, étapes, coût et arrêt par leur route", () => {
  const v = deriveBureau(base({ workflows: [
    { id: "w1", title: "Veille", status: "running", steps: ["a", "b"], current: 1, cost: { usd: 0.04, estimated: true }, agentIds: [] },
    { id: "w2", title: "", status: "paused", steps: [], current: 0, agentIds: [] },
    { id: "w3", title: "Prop", status: "pending_approval", steps: [], current: 0, agentIds: [] },
    { id: "w4", title: "Fini", status: "done", steps: [], current: 0, agentIds: [] },
  ] }));
  assert.deepEqual(v.unattributed.map((t) => [t.title, t.status, t.cancelId]), [["Veille", "en cours", null], ["Workflow", "en pause", "w2"], ["Prop", "attend votre accord", null]]);
  assert.deepEqual(v.unattributed[0].steps.map((s) => s.state), ["done", "now"]);
  assert.deepEqual([v.unattributed[0].costUsd, v.unattributed[0].costEstimated], [0.04, true]);
  assert.equal(v.unattributed[1].costUsd, null);
  // Seule une proposition en attente a un écran qui la montre.
  assert.deepEqual(v.unattributed.map((t) => t.target), [null, null, { nav: "proposals" }]);
});

test("run agentique d'un modèle inconnu : sans IA identifiée", () => {
  const v = deriveBureau(base({ agentic: [{ id: "s", goal: "", model: "simulation:local", agentIds: [], status: "running", iterations: 1, toolCalls: 1, updatedAt: NOW }] }));
  assert.equal(v.unattributed[0].title, "Run agentique");
  assert.equal(v.unattributed[0].detail, "1 itération, 1 appel d'outils");
});

test("événements : réunion (tour N) à plusieurs, réponse seule au poste, fin de tour", () => {
  let s: LiveState = EMPTY_LIVE;
  s = reduceLive(s, msg("m1", "c1", "codex", 2), NOW);
  s = reduceLive(s, msg("m2", "c1", "kimi", 2), NOW);
  s = reduceLive(s, msg("m3", "c2", "claude", 1), NOW);
  s = reduceLive(s, { type: "message.chunk", messageId: "m3", delta: "x" }, NOW);
  // Une trame de raisonnement est aussi une nouvelle de la réponse.
  const thought = reduceLive(s, { type: "message.thinking", messageId: "m3", delta: "…" }, NOW + 5_000);
  assert.equal(thought.convs.c2.at, NOW + 5_000);
  let v = deriveBureau(base({ live: s, connectors: parseConnectors({ connectors: [conn("codex", "Codex"), conn("kimi", "Kimi"), conn("claude", "Claude")] }) }));
  const kimi = v.agents.find((a) => a.key === "kimi")!;
  assert.equal(kimi.status, "meeting");
  assert.equal(kimi.place, "meeting");
  assert.equal(kimi.bubble, "tour 2");
  assert.deepEqual(kimi.tasks[0].target, { nav: "chats", conversation_id: "c1" });
  const claude = v.agents.find((a) => a.key === "claude")!;
  assert.equal(claude.status, "working");
  assert.equal(claude.bubble, "répond");
  assert.equal(claude.line, "Répond dans une discussion");
  // Réponse terminée : plus au travail ; fin du tour : la réunion se vide.
  s = reduceLive(s, { type: "message.done", messageId: "m3", status: "done" }, NOW);
  s = reduceLive(s, { type: "turn.complete", conversationId: "c1" }, NOW);
  v = deriveBureau(base({ live: s, connectors: parseConnectors({ connectors: [conn("kimi", "Kimi"), conn("claude", "Claude")] }) }));
  assert.deepEqual(v.agents.map((a) => a.status), ["idle", "idle"]);
});

test("événements : pas de nouvelles après 2 min, oubli après 15 min ; tour 0 = en réunion", () => {
  let s = reduceLive(EMPTY_LIVE, msg("m1", "c1", "codex", 0), NOW);
  s = reduceLive(s, msg("m2", "c1", "kimi", 0, "pending"), NOW);
  s = reduceLive(s, msg("m3", "c2", "claude", 1), NOW);
  const cs = parseConnectors({ connectors: [conn("codex", "Codex"), conn("kimi", "Kimi"), conn("claude", "Claude")] });
  const at = (now: number) => deriveBureau(base({ live: s, connectors: cs, now }));
  assert.equal(at(NOW).agents.find((a) => a.key === "codex")!.bubble, "en réunion");
  assert.equal(at(NOW).agents.find((a) => a.key === "codex")!.line, "Discussion en cours");
  assert.equal(at(NOW + STALE_MS + 60_000).agents.find((a) => a.key === "codex")!.bubble, "pas de nouvelles depuis 3 min");
  assert.equal(at(NOW + STALE_MS + 60_000).agents.find((a) => a.key === "claude")!.bubble, "pas de nouvelles depuis 3 min");
  assert.equal(at(NOW + FORGET_MS + 1).agents.find((a) => a.key === "codex")!.status, "idle");
});

test("événements sans rapport ou incomplets : état inchangé", () => {
  const s = reduceLive(EMPTY_LIVE, msg("m1", "c1", "codex", 1), NOW);
  assert.equal(reduceLive(s, { type: "message.chunk", messageId: "inconnu", delta: "" }, NOW), s);
  assert.equal(reduceLive(s, { type: "turn.complete", conversationId: "autre" }, NOW), s);
  assert.equal(reduceLive(s, { type: "error", message: "x" }, NOW), s);
  assert.equal(reduceLive(s, { type: "quota.update", provider: { id: 1 } } as unknown as ServerEvent, NOW), s);
  const user = msg("u", "c1", "user", 0);
  (user as { message: { role: string } }).message.role = "user";
  assert.equal(reduceLive(s, user, NOW), s);
  const stopped = reduceLive(s, { type: "discussion.stopped", conversationId: "c1" }, NOW);
  assert.deepEqual(stopped.convs, {});
  const cd = reduceLive(s, { type: "cooldown", connectorId: "codex", connectorName: "Codex", reason: "", until: NOW + 1000 }, NOW);
  assert.equal(cd.cooldowns.codex, NOW + 1000);
  const q = reduceLive(s, { type: "quota.update", provider: { id: "codex", windows: [{ used_pct: 100 }] } } as unknown as ServerEvent, NOW);
  assert.equal(q.quotas.codex.full, true);
  assert.equal(deriveBureau(base({ live: cd, connectors: parseConnectors({ connectors: [conn("codex", "Codex", { request_ready: false })] }) })).agents[0].status, "cooldown");
});

test("ordre : qui vous attend d'abord, puis pause, réunion, travail, repos", () => {
  const v = deriveBureau(base({
    connectors: parseConnectors({ connectors: [conn("claude", "Claude"), conn("codex", "Codex"), conn("gemini", "Gemini", { request_ready: false, health: { cooldownUntil: NOW + 1 } })] }),
    agentic: [{ id: "r", goal: "x", model: "openai/gpt-5", agentIds: ["codex"], status: "needs_confirm", iterations: 0, toolCalls: 0, updatedAt: NOW }],
  }));
  assert.deepEqual(v.agents.map((a) => a.status), ["waiting", "cooldown", "idle"]);
});

test("utilitaires : heure de Paris, titre court", () => {
  assert.equal(parisTime(Date.parse("2026-01-15T17:05:00Z")), "18 h 05");
  assert.equal(shortTitle("  court  "), "court");
  assert.equal(shortTitle("abcdefghij", 5), "abcd…");
});

test("mission qui pilote un run : une seule tâche ; run en attente → la mission attend", () => {
  const v = deriveBureau(base({
    agentic: [
      { id: "a1", goal: "Sous-run", model: "opus", agentIds: ["claude"], status: "running", iterations: 4, toolCalls: 9, updatedAt: NOW },
      { id: "a2", goal: "Sous-run 2", model: "openai/gpt-5", agentIds: ["codex"], status: "needs_confirm", iterations: 1, toolCalls: 1, updatedAt: null },
    ],
    engine: [
      { id: "e1", goal: "Corriger le cache", status: "executing", phase: "execute", agenticRunId: "a1", updatedAt: null, agentIds: ["claude"] },
      { id: "e2", goal: "Migrer", status: "executing", phase: "execute", agenticRunId: "a2", updatedAt: null, agentIds: ["codex"] },
    ],
    day: { ids: ["agentic_run:a2"], total: 1 },
  }));
  const claude = v.agents.find((a) => a.key === "claude")!;
  assert.deepEqual(claude.tasks.map((t) => [t.id, t.detail]), [["engine:e1", "4 itérations, 9 appels d'outils"]]);
  const codex = v.agents.find((a) => a.key === "codex")!;
  assert.equal(codex.status, "waiting");
  assert.equal(codex.line, "Migrer : attend votre accord");
  assert.equal(v.pendingOther, 0);
});

test("run sans nouvelles depuis 2 min : on le dit au lieu de taper", () => {
  const v = deriveBureau(base({ agentic: [{ id: "r", goal: "Long travail", model: "opus", agentIds: ["claude"], status: "running", iterations: 1, toolCalls: 1, updatedAt: NOW - STALE_MS - 4 * 60_000 }] }));
  assert.equal(v.agents.find((a) => a.key === "claude")!.bubble, "pas de nouvelles depuis 6 min");
});

test("remise à zéro des discussions suivies (montage, reconnexion)", () => {
  const s = reduceLive(EMPTY_LIVE, msg("m1", "c1", "codex", 1), NOW);
  const cd = reduceLive(s, { type: "cooldown", connectorId: "codex", connectorName: "Codex", reason: "", until: NOW + 1 }, NOW);
  const r = reduceLive(cd, { type: "bureau.reset" }, NOW);
  assert.deepEqual([r.convs, r.msgConv, r.cooldowns], [{}, {}, { codex: NOW + 1 }]);
});

test("relecture à l'ouverture : conversations récentes, réponses encore en cours", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const convs = { conversations: [
    { id: "a", updated_at: iso(NOW - 60_000) }, { id: "b", updated_at: iso(NOW - FORGET_MS - 1) }, { id: "c", updated_at: "abîmé" },
    { id: "d", updated_at: iso(NOW) }, { id: "e", updated_at: iso(NOW) }, { id: "f", updated_at: iso(NOW) },
  ] };
  assert.deepEqual(recentConversations(convs, NOW), ["a", "d", "e", "f"]);
  assert.deepEqual(recentConversations(null, NOW), []);
  const events = liveMessages({ messages: [
    { id: "1", conversation_id: "a", author_id: "codex", status: "streaming", round: 2, role: "assistant" },
    { id: "2", conversation_id: "a", author_id: "kimi", status: "pending", role: "assistant" },
    { id: "3", conversation_id: "a", author_id: "claude", status: "done", round: 1, role: "assistant" },
    { id: 4, conversation_id: "a", author_id: "x", status: "pending" },
  ] });
  assert.deepEqual(events.map((e) => e.type === "message.created" ? [e.message.id, e.message.round] : null), [["1", 2], ["2", 0]]);
  assert.deepEqual(liveMessages(undefined), []);
  let s = EMPTY_LIVE;
  for (const e of events) s = reduceLive(s, e, NOW);
  const v = deriveBureau(base({ live: s, connectors: parseConnectors({ connectors: [conn("codex", "Codex"), conn("kimi", "Kimi")] }) }));
  assert.deepEqual(v.agents.map((a) => a.status), ["meeting", "meeting"]);
});

test("travail d'une IA absente du bureau : montré sans IA, jamais masqué", () => {
  const v = deriveBureau(base({
    connectors: parseConnectors({ connectors: [conn("claude", "Claude"), conn("grok_api", "Grok (API)", { enabled: false })] }),
    agentic: [{ id: "g", goal: "Veille X", model: "x-ai/grok-4", agentIds: ["grok_api"], status: "running", iterations: 1, toolCalls: 0, updatedAt: NOW }],
  }));
  assert.deepEqual(v.unattributed.map((t) => t.title), ["Veille X"]);
  assert.deepEqual(v.offline.map((o) => o.id), ["grok"]);
});

test("demandes à valider déjà montrées par leur travail : comptées une fois", () => {
  const v = deriveBureau(base({
    agentic: [{ id: "s", goal: "", model: "simulation:local", agentIds: [], status: "needs_confirm", iterations: 0, toolCalls: 0, updatedAt: NOW }],
    engine: [{ id: "e", goal: "Plan", status: "awaiting_plan_approval", phase: "plan", agenticRunId: null, updatedAt: NOW, agentIds: [] }],
    workflows: [{ id: "w", title: "Prop", status: "pending_approval", steps: [], current: 0, agentIds: [] }],
    day: { ids: ["agentic_run:s", "engine_plan:e", "workflow:w", "question:q"], total: 4 },
  }));
  assert.equal(v.pendingOther, 1);
});

test("au travail mais périmé : marqué pour ne plus être animé", () => {
  const fresh = deriveBureau(base({ agentic: [{ id: "r", goal: "x", model: "opus", agentIds: ["claude"], status: "running", iterations: 0, toolCalls: 0, updatedAt: NOW }] }));
  assert.equal(fresh.agents.find((a) => a.key === "claude")!.stale, false);
  const old = deriveBureau(base({ agentic: [{ id: "r", goal: "x", model: "opus", agentIds: ["claude"], status: "running", iterations: 0, toolCalls: 0, updatedAt: NOW - STALE_MS - 1 }] }));
  assert.equal(old.agents.find((a) => a.key === "claude")!.stale, true);
});

test("relevé de quotas frais : remplace les mises à jour reçues avant lui", () => {
  const s = reduceLive(EMPTY_LIVE, { type: "quota.update", provider: { id: "codex", windows: [{ used_pct: 100 }] } } as unknown as ServerEvent, NOW);
  assert.deepEqual(reduceLive(s, { type: "bureau.quotas" }, NOW).quotas, {});
  assert.deepEqual(reduceLive(s, { type: "bureau.reset" }, NOW).quotas, {});
});

test("mission qui vérifie après la fin de son run : le run est relu pour garder l'IA", () => {
  const engine = [
    { id: "e1", goal: "", status: "reviewing", phase: "review", agenticRunId: "done-run", updatedAt: NOW, agentIds: ["codex"] },
    { id: "e2", goal: "", status: "executing", phase: "execute", agenticRunId: "live", updatedAt: NOW, agentIds: ["claude"] },
    { id: "e3", goal: "", status: "done", phase: null, agenticRunId: "old", updatedAt: NOW, agentIds: [] },
    { id: "e4", goal: "", status: "planning", phase: "plan", agenticRunId: null, updatedAt: NOW, agentIds: [] },
  ];
  const live = [{ id: "live", goal: "", model: "opus", agentIds: ["claude"], status: "running", iterations: 0, toolCalls: 0, updatedAt: NOW }];
  assert.deepEqual(missingRuns(engine, live), ["done-run"]);
  assert.deepEqual(missingRuns(null, null), []);
  assert.deepEqual(parseAgenticOne({ ok: true, run: { id: "done-run", status: "done", model: "openai/gpt-5" } })?.model, "openai/gpt-5");
  assert.equal(parseAgenticOne({ ok: false }), null);
  assert.equal(parseAgenticOne(null), null);
  const done = parseAgenticOne({ ok: true, run: { id: "done-run", status: "done", model: "openai/gpt-5" } })!;
  const v = deriveBureau(base({ engine, agentic: [...live, done] }));
  assert.deepEqual(v.agents.find((a) => a.key === "codex")!.tasks.map((t) => t.id), ["engine:e1"]);
});

test("références de messages purgées à la fin d'une réponse ou d'un tour", () => {
  let s = reduceLive(EMPTY_LIVE, msg("m1", "c1", "codex", 1), NOW);
  s = reduceLive(s, msg("m2", "c1", "kimi", 1), NOW);
  s = reduceLive(s, { type: "message.done", messageId: "m1", status: "done" }, NOW);
  assert.deepEqual(Object.keys(s.msgConv), ["m2"]);
  s = reduceLive(s, { type: "turn.complete", conversationId: "c1" }, NOW);
  assert.deepEqual(s.msgConv, {});
});

test("demandes sans IA : depuis le total non plafonné, moins celles déjà montrées", () => {
  const runs = Array.from({ length: 21 }, (_, i) => ({ id: `r${i}`, goal: "", model: "simulation:local", agentIds: [], status: "needs_confirm", iterations: 0, toolCalls: 0, updatedAt: NOW }));
  const v = deriveBureau(base({ agentic: runs, day: { ids: runs.slice(0, 20).map((r) => `agentic_run:${r.id}`), total: 21 } }));
  assert.equal(v.pendingOther, 0);
});

// ── Le bureau par projet (décision D4) ──────────────────────────────────

const run = (id: string, agent: string, projectId?: string) => ({ id, goal: id, model: "m", agentIds: agent ? [agent] : [], status: "running", iterations: 0, toolCalls: 0, updatedAt: NOW, ...(projectId ? { projectId } : {}) });
const parts = (over: Partial<Sources> = {}): Sources => base({
  connectors: parseConnectors({ connectors: [conn("claude", "Claude"), conn("codex", "Codex"), conn("gemini", "Gemini"), conn("kimi", "Kimi")] }),
  agentic: [run("r1", "claude", "p1"), run("r2", "gemini", "p2"), run("r3", "", "p1"), run("r4", "kimi")],
  engine: [{ id: "e", goal: "Migrer", status: "executing", phase: "execute", agenticRunId: null, updatedAt: NOW, agentIds: ["codex"], projectId: "p1" }],
  workflows: [{ id: "w", title: "Veille", status: "running", steps: [], current: 0, agentIds: ["gemini"], projectIds: ["p1", "p2"] }],
  day: { ids: [], total: 3 }, ...over,
});
const status = (v: ReturnType<typeof deriveBureau>) => Object.fromEntries(v.agents.map((a) => [a.key, [a.status, a.tasks.map((t) => t.id).sort().join(",")]]));

test("réponses : projet d'un run, d'une mission, d'un workflow ; projets et conversations rattachées", () => {
  assert.equal(parseAgentic({ runs: [{ id: "r", status: "running", project_id: "p1" }] })?.[0].projectId, "p1");
  assert.equal(parseAgentic({ runs: [{ id: "r", status: "running", project_id: null }] })?.[0].projectId, undefined);
  assert.equal(parseEngine({ runs: [{ id: "e", status: "executing", project_id: "p2" }] })?.[0].projectId, "p2");
  assert.deepEqual(parseWorkflows({ workflows: [{ id: "w", status: "running", project_ids: ["p1", 3, "p2"] }] })?.[0].projectIds, ["p1", "p2"]);
  assert.deepEqual(parseProjects({ projects: [{ id: "p1", name: "Devis" }, { id: "p2" }, null] }), [{ id: "p1", name: "Devis" }]);
  assert.equal(parseProjects({ error: "x" }), null);
  assert.deepEqual(parseConvProjects({ conversations: [{ id: "c1", project_id: "p1" }, { id: "c2", project_id: null }, { id: 3 }] }), { c1: "p1", c2: null });
  assert.equal(parseConvProjects(null), null);
});

test("vue d'un projet : une IA n'y travaille que si un travail réel du projet porte son id", () => {
  assert.deepEqual(status(deriveBureau(parts())), {
    claude: ["working", "agentic:r1"], codex: ["working", "engine:e"], gemini: ["working", "agentic:r2,workflow:w"], kimi: ["working", "agentic:r4"],
  });
  const p1 = deriveBureau(parts({ project: "p1" }));
  assert.deepEqual(status(p1), { claude: ["working", "agentic:r1"], codex: ["working", "engine:e"], gemini: ["working", "workflow:w"], kimi: ["idle", ""] });
  assert.deepEqual(p1.unattributed.map((t) => t.id), ["agentic:r3"], "sans IA identifiée : seulement ce projet");
  assert.equal(p1.pendingOther, 0, "demandes à valider sans projet connu : pas dans la vue d'un projet");
  const p2 = deriveBureau(parts({ project: "p2" }));
  assert.deepEqual(status(p2), { claude: ["idle", ""], codex: ["idle", ""], gemini: ["working", "agentic:r2,workflow:w"], kimi: ["idle", ""] });
  assert.deepEqual(p2.unattributed, []);
  assert.deepEqual(status(deriveBureau(parts({ project: "p3" }))), { claude: ["idle", ""], codex: ["idle", ""], gemini: ["idle", ""], kimi: ["idle", ""] });
  assert.deepEqual(deriveBureau(parts()).agents.find((a) => a.key === "gemini")!.tasks.map((t) => t.projects), [["p2"], ["p1", "p2"]]);
});

test("au repos : sans travail réel dans le projet, assise à son poste, jamais en pause ni en réunion ailleurs", () => {
  let live = reduceLive(EMPTY_LIVE, msg("m1", "c2", "claude", 1), NOW);
  live = reduceLive(live, msg("m2", "c2", "gemini", 1), NOW);
  live = reduceLive(live, msg("m3", "c1", "kimi", 0), NOW);
  const src = parts({
    agentic: [], engine: [], workflows: [], live, convProjects: { c1: "p1" },
    connectors: parseConnectors({ connectors: [conn("claude", "Claude"), conn("gemini", "Gemini"), conn("kimi", "Kimi"), conn("codex", "Codex", { health: { ok: false, cooldownUntil: NOW + 600_000 } })] }),
  });
  assert.deepEqual(deriveBureau(src).agents.map((a) => [a.key, a.status]), [["codex", "cooldown"], ["claude", "meeting"], ["gemini", "meeting"], ["kimi", "working"]]);
  const p1 = deriveBureau({ ...src, project: "p1" });
  for (const a of p1.agents.filter((x) => x.key !== "kimi")) {
    assert.deepEqual([a.status, a.place, a.bubble, a.line], ["idle", "desk", "au repos", "Au repos dans ce projet"], a.key);
  }
  assert.deepEqual(p1.agents.find((a) => a.key === "kimi")!.tasks.map((t) => [t.id, t.projects]), [["discussion:c1", ["p1"]]]);
});

test("projet mémorisé : appliqué seulement s'il figure dans la liste lue ; liste absente ou en échec → tous", () => {
  const list = [{ id: "p1", name: "Devis" }];
  assert.deepEqual([activeProject("p1", list), activeProject("p1", null), activeProject("p-disparu", list), activeProject(null, list)], ["p1", null, null, null]);
});

test("conversation rattachée en direct ; réponse dans une conversation pas encore lue → relecture", () => {
  const bound = { type: "conversation.project_bound", conversationId: "c2", projectId: "p1" } as ServerEvent;
  assert.deepEqual(bindConvProject({ c1: "p1", c2: null }, bound), { c1: "p1", c2: "p1" });
  assert.equal(bindConvProject(null, bound), null, "liste pas encore lue : la relecture la donnera");
  const same = { c1: "p1" };
  assert.equal(bindConvProject(same, msg("m", "c1", "kimi", 1)), same);
  assert.deepEqual([unknownConversation({ c1: "p1", c2: null }, msg("m", "c3", "kimi", 1)), unknownConversation({ c1: "p1", c2: null }, msg("m", "c2", "kimi", 1)),
    unknownConversation(null, msg("m", "c3", "kimi", 1)), unknownConversation({}, bound)], [true, false, false, false]);
});

test("vue d'un projet : les IA qui vous attendent hors de ce projet restent comptées", () => {
  const src = parts({ agentic: [run("r1", "claude", "p1"), { ...run("r2", "gemini", "p2"), status: "needs_confirm" }, { ...run("r5", "kimi"), status: "needs_confirm" }], day: { ids: [], total: 2 } });
  assert.equal(deriveBureau(src).waitingElsewhere, 0);
  assert.equal(deriveBureau({ ...src, project: "p1" }).waitingElsewhere, 1);
  assert.equal(deriveBureau({ ...src, project: "p2" }).waitingElsewhere, 0);
  // Travail sans IA présente (déconnectée) qui attend, et demandes à valider sans IA : comptés aussi.
  const off = parts({ agentic: [{ ...run("r6", "grok_api", "p2"), status: "needs_confirm" }, { ...run("r7", "", "p1"), status: "needs_confirm" }], day: { ids: [], total: 4 } });
  assert.equal(deriveBureau({ ...off, project: "p1" }).waitingElsewhere, 1, "seul le run de Grok est attribué hors projet");
  // La même IA attend dans le projet et ailleurs : l'attente d'ailleurs reste comptée.
  const both = parts({ agentic: [{ ...run("r8", "gemini", "p1"), status: "needs_confirm" }, { ...run("r9", "gemini", "p2"), status: "needs_confirm" }], day: { ids: [], total: 2 } });
  assert.equal(deriveBureau({ ...both, project: "p1" }).waitingElsewhere, 1);
});

test("travaux pas encore lus (ou lecture en échec) : on ne dit pas « rien en cours »", () => {
  assert.equal(deriveBureau(parts()).tasksKnown, true);
  for (const k of ["agentic", "engine", "workflows"] as const) assert.equal(deriveBureau(parts({ [k]: null, project: "p1" })).tasksKnown, false, k);
  assert.equal(deriveBureau(parts({ convProjects: null, project: "p1" })).tasksKnown, false, "discussions du projet inconnues");
  assert.equal(deriveBureau(parts({ convProjects: null })).tasksKnown, true, "« Tous » : les discussions ne dépendent pas de leur projet");
});

test("vue d'un projet : accords du projet comptés avec ou sans IA ; accords non attribuables pas classés « hors projet » tant que les travaux ne sont pas lus", () => {
  const src = parts({ agentic: [{ ...run("r1", "claude", "p1"), status: "needs_confirm" }, { ...run("r3", "", "p1"), status: "needs_confirm" }], engine: [], workflows: [], day: { ids: [], total: 3 } });
  const p1 = deriveBureau({ ...src, project: "p1" });
  assert.equal(p1.waitingHere, 2, "run de Claude + run sans IA du projet");
  assert.equal(p1.waitingUnknown, 1, "une demande sans IA ni projet connu");
  assert.equal(deriveBureau({ ...src, workflows: null, project: "p1" }).waitingElsewhere, 0, "travaux pas tous lus : rien d'affirmé hors projet");
});

test("rattachements reçus en direct : gardés face à une relecture plus ancienne ou avant la première lecture", () => {
  assert.deepEqual(mergeConvProjects(null, { c1: null, c2: null }, { c1: "p1" }), { c1: "p1", c2: null });
  assert.deepEqual(mergeConvProjects({ c3: "p2" }, { c1: null }, { c1: "p1" }), { c3: "p2", c1: "p1" });
  assert.deepEqual(mergeConvProjects({ c3: "p2" }, null, {}), { c3: "p2" });
  assert.equal(mergeConvProjects(null, null, { c1: "p1" }), null, "pas encore lue : la table reste inconnue");
});

test("workflow en pause avec confirmation vivante : attente dans son projet, jamais ailleurs ni comptée deux fois", () => {
  for (const agentIds of [[], ["claude"], ["claude", "gemini"]]) {
    const src = base({ workflows: [{ id: "w", title: "Confirmer", status: "paused", steps: [], current: 0, agentIds, projectIds: ["A"], awaitingConfirmation: true }], day: { ids: Array.from({ length: 20 }, (_, i) => `question:${i}`), total: 21 } });
    const a = deriveBureau({ ...src, project: "A" });
    assert.deepEqual([a.waitingHere, a.waitingElsewhere, a.waitingUnknown], [1, 0, 20]);
    const b = deriveBureau({ ...src, project: "B" });
    assert.deepEqual([b.waitingHere, b.waitingElsewhere, b.waitingUnknown], [0, 1, 20]);
    assert.equal(deriveBureau(src).pendingOther, 20);
    assert.equal(deriveBureau({ ...src, workflows: src.workflows!.map(w => ({ ...w, awaitingConfirmation: false })), day: { ids: [], total: 0 } }).waitingHere, 0, "pause sans confirmation connue : pas d'accord inventé");
  }
});

test("confirmation de workflow : seul le booléen du serveur est accepté", () => {
  for (const value of [true, false, "true", 1, null]) {
    const [workflow] = parseWorkflows({ workflows: [{ id: "w", status: "paused", awaiting_confirmation: value }] })!;
    assert.equal(workflow.awaitingConfirmation, typeof value === "boolean" ? value : undefined);
  }
});

test("question : projet de sa conversation conservé ; demande non attribuable distincte d'une demande extérieure", () => {
  const day = parseDay({ ok: true, to_validate: { total: 3, items: [
    { id: "question:a", target: { conversation_id: "ca" } },
    { id: "question:b", target: { conversation_id: "cb" } },
    { id: "question:x", target: { conversation_id: 42 } },
  ] } });
  const v = deriveBureau(base({ day, convProjects: { ca: "A", cb: "B" }, project: "A" }));
  assert.deepEqual([v.waitingHere, v.waitingElsewhere, v.waitingUnknown], [1, 1, 1]);
});

import { botsAtWork, parseConvBots, EMPTY_LIVE as EMPTY_LIVE_BOTS } from "./bureau_state.ts";

test("assistants au travail : une discussion d'assistant où une IA parle, sous le nom de l'assistant", () => {
  const bots = parseConvBots({ conversations: [{ id: "c1", assistant_id: "a1" }, { id: "c2", assistant_id: null }, { id: "c3", assistant_id: "inconnu" }] }, { assistants: [{ id: "a1", name: "Léa" }] });
  assert.deepEqual(bots, { c1: "Léa" });
  const live = { ...EMPTY_LIVE_BOTS, convs: { c1: { at: 5, authors: { claude: { round: 0, at: 5, active: true } } }, c2: { at: 6, authors: { codex: { round: 0, at: 6, active: true } } } } };
  assert.deepEqual(botsAtWork(live, bots), [{ key: "bot\nc1", agent: "claude", name: "Léa", at: 5 }]);
  assert.deepEqual(botsAtWork({ ...live, convs: { c1: { at: 5, authors: { claude: { round: 0, at: 5, active: false } } } } }, bots), [], "elle a fini de répondre");
  assert.deepEqual(botsAtWork(live, null), []);
  assert.equal(parseConvBots({ error: "x" }, { assistants: [] }), null);
});


test("tâche autonome et mission en cours : arrêtables depuis le bureau", () => {
  const v = deriveBureau(base({
    agentic: [{ id: "a1", goal: "Ranger", model: "x", agentIds: [], status: "running", iterations: 1, toolCalls: 1, updatedAt: NOW }],
    engine: [{ id: "e1", goal: "Mission", status: "executing", phase: "execute", agenticRunId: null, updatedAt: NOW, agentIds: [] }],
  }));
  assert.deepEqual(v.unattributed.map((t) => [t.id, t.cancelId]).sort(), [["agentic:a1", "a1"], ["engine:e1", "e1"]]);
});
