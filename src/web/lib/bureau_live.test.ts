import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTION_STALE_MS, BUBBLE_GAP_MS, EMPTY_BUREAU_LIVE, VERBS, actionIcon, actionText, currentAction, latestAction, movesAction, nextChange, nextStale, parseBureauActions, projectMessages, reduceBureauLive, runIn, shownAction, taskRuns, waitingRuns, type BureauLive } from "./bureau_live.ts";
import type { EngineLite, Task } from "./bureau_state.ts";
import { ICONS } from "./bureau_icons.ts";
import type { ServerEvent } from "./types.ts";

const T = 1_000_000;
const play = (evs: Array<[number, unknown]>, s: BureauLive = EMPTY_BUREAU_LIVE): BureauLive =>
  evs.reduce((acc, [at, e]) => reduceBureauLive(acc, e as ServerEvent, at), s);
const hook = (toolName?: string, extra: Record<string, unknown> = {}) => ({ type: "cli.hook", runId: "r", kind: "chat", seq: 1, ts: "", event: "PreToolUse", agent: "claude", toolName, ...extra });
const tool = (fnName: string, phase: string, agentIds = ["gemini_api"], object?: string) => ({ type: "agentic.tool", runId: "a", agentIds, fnName, phase, at: "", object });
const state = (st: string, agent = "claude") => ({ type: "cli.state", runId: "r", state: st, agent });
const text = (s: BureauLive, key: string, at: number): string | null => {
  const a = currentAction(s, key, at);
  return a ? actionText(a) : null;
};
const one = (e: unknown, key = "claude"): string | null => text(play([[T, e]]), key, T);

test("outils : verbe fixe, objet du serveur, sinon repli ; refus ; IA inconnue muette", () => {
  const cases: Array<[unknown, string, string?]> = [
    [hook("Read", { object: "rapport.pdf" }), "lit rapport.pdf"], [hook("Read"), "lit un document"],
    [hook("Edit", { object: "devis.md" }), "modifie devis.md"], [hook("Bash", { object: "npm" }), "lance une commande npm"],
    [hook("WebFetch", { object: "example.com" }), "consulte example.com"], [hook("Grep", { object: "x" }), "lit des fichiers"],
    [hook("mcp__notion__search"), "utilise un outil externe"], [hook("Task"), "confie une sous-tâche"], [hook("Agent"), "confie une sous-tâche"], [hook("Inventé"), "travaille"], [hook(), "travaille"],
    // Objet hors de la forme garantie par le serveur (qui filtre aussi les secrets) : jamais affiché.
    [hook("Read", { object: "../home/.env x" }), "lit un document"], [hook("Bash", { decision: "deny" }), "action refusée par boby"],
    [tool("tavily__search", "start"), "cherche sur le web", "gemini"], [tool("filesystem__read_text_file", "start", ["gemini"], "a.txt"), "lit a.txt", "gemini"],
    [tool("filesystem__write_file", "start"), "modifie un fichier", "gemini"], [tool("filesystem__directory_tree", "start"), "lit des fichiers", "gemini"],
    [tool("outil_inconnu", "start"), "travaille", "gemini"], [state("waiting_permission"), "attend votre feu vert"],
    [state("waiting_human"), "a une question pour vous"], [state("compacting"), "fait de la place dans sa mémoire"],
    [state("stopped"), "a terminé, à relire"],
  ];
  for (const [e, expected, key] of cases) assert.equal(one(e, key), expected);
  assert.equal(actionIcon(currentAction(play([[T, hook("Bash")]]), "claude", T)!), "commande");
  // Sans IA identifiée, ou phase de mission (elle ne dit pas quelle IA la mène) : personne ne parle.
  const phase = { type: "engine.phase", runId: "m1", phase: "plan", status: "started" };
  for (const e of [{ ...hook("Read"), agent: undefined }, { ...state("compacting"), agent: undefined }, tool("tavily__search", "start", []), phase]) assert.equal(play([[T, e]]), EMPTY_BUREAU_LIVE);
});

test("fins : outil, état, run ; une fin d'outil n'efface pas une attente", () => {
  const after = (first: unknown, then: unknown, key = "claude"): string | null => text(play([[T, first], [T + 2_000, then]]), key, T + 2_000);
  assert.equal(after(hook("Read"), hook("Read", { event: "PostToolUse" })), "lit un document");
  assert.equal(after(tool("tavily__search", "start", ["gemini", "kimi"]), tool("tavily__search", "end", ["gemini", "kimi"]), "kimi"), null);
  assert.equal(after(state("waiting_permission", "gemini"), tool("x__y", "end", ["gemini"]), "gemini"), "attend votre feu vert");
  assert.equal(after(state("compacting"), state("working")), null);
  assert.equal(after(hook("Read"), state("working")), "lit un document");
  assert.equal(after(hook("Read"), state("ended")), null);
  // Deux runs de la même IA : la fin de l'un rend la bulle à l'autre ; une attente passe devant.
  assert.equal(after(tool("x__y", "start", ["gemini"]), { ...tool("x__y", "end", ["gemini"]), runId: "autre" }, "gemini"), "travaille");
  assert.equal(after(hook("Read"), { ...state("ended"), runId: "autre" }), "lit un document");
  const two = play([[T, hook("Read")], [T + 2_000, { ...hook("Edit"), runId: "B" }], [T + 4_000, { ...state("ended"), runId: "B" }]]);
  assert.equal(text(two, "claude", T + 4_000), "lit un document");
  assert.equal(text(play([[T, state("waiting_human")], [T + 2_000, { ...hook("Bash"), runId: "B" }]]), "claude", T + 2_000), "a une question pour vous");
  // Priorité (spec 023 §A.3) : la pause l'emporte sur l'action ; l'attente aussi, sauf une action d'attente.
  // … sauf si l'action est plus récente que la dernière relecture (run repris juste après votre accord).
  // Attente : seule une action du run qui attendait (repris après votre accord) passe devant.
  const a = currentAction(play([[T, hook("Read")]]), "claude", T)!, w = currentAction(play([[T, state("waiting_human")]]), "claude", T)!;
  const ag = currentAction(play([[T, tool("x__y", "start", ["claude"])]]), "claude", T)!;
  const view = (status: string, waiting: string[] = []) => ({ status, waitingRuns: waiting });
  assert.deepEqual([shownAction(a, view("working"), T + 1), shownAction(a, view("cooldown"), T + 1), shownAction(a, view("waiting"), T + 1), shownAction(w, view("waiting"), T + 1)], [a, null, null, w]);
  assert.deepEqual([shownAction(a, view("waiting"), T - 1), shownAction(ag, view("waiting", ["a"]), T - 1), shownAction(a, view("cooldown"), T - 1)], [null, ag, a]);
  const resumed = currentAction(play([[T, { ...hook("Read"), runId: "agentic-cli", parentRunId: "a" }]]), "claude", T)!;
  assert.equal(shownAction(resumed, view("waiting", ["a"]), T - 1), resumed);
  // Action du même run antérieure à la relecture qui le dit en attente : l'attente l'emporte.
  assert.deepEqual([shownAction(ag, view("waiting", ["a"]), T + 1), shownAction(resumed, view("waiting", ["a"]), T + 1)], [null, null]);
  const task = (id: string, surface: string, status = "attend votre accord") => ({ id, surface, status }) as Task;
  const engine = [{ id: "m1", agenticRunId: "child" }] as EngineLite[];
  assert.deepEqual(waitingRuns([task("agentic:r1", "agentic"), task("engine:m1", "engine"), task("agentic:r2", "agentic", "en cours")], engine), ["r1", "child"]);
  // Pause en direct : l'action s'efface tout de suite.
  assert.equal(after(hook("Read"), { type: "cooldown", connectorId: "claude", connectorName: "Claude", reason: "quota", until: T + 60_000 }), null);
  const soon = play([[T, hook("Read")], [T + 100, { type: "cooldown", connectorId: "claude", connectorName: "Claude", reason: "quota", until: T + 60_000 }]]);
  assert.equal(text(soon, "claude", T + 100), null, "la pause passe avant le rythme de 1,5 s");
  assert.equal(after(hook("Read"), { type: "quota.update", provider: { id: "claude", windows: [{ used_pct: 100 }] } }), null);
});

test("une bulle par IA au plus toutes les 1,5 s ; la dernière attend son tour", () => {
  let s = play([[T, hook("Read")], [T + 200, hook("Edit")], [T + 400, hook("Bash")]]);
  assert.equal(text(s, "claude", T + 400), "lit un document");
  assert.equal(nextChange(s, T + 400), BUBBLE_GAP_MS - 400);
  assert.equal(text(s, "claude", T + BUBBLE_GAP_MS), "lance une commande");
  assert.equal(nextChange(s, T + BUBBLE_GAP_MS), null, "tour passé : plus rien à attendre (pas de boucle de rendu)");
  // Le tour suivant compte depuis l'affichage de la précédente.
  s = play([[T + BUBBLE_GAP_MS + 100, hook("Grep")]], s);
  assert.equal(text(s, "claude", T + BUBBLE_GAP_MS + 100), "lance une commande");
  assert.equal(text(s, "claude", T + 2 * BUBBLE_GAP_MS), "lit des fichiers");
  // Rafale du même outil, ou retour à l'action affichée : aucune attente.
  assert.equal(nextChange(play([[T, hook("Read")], [T + 300, hook("Read")]]), T + 300), null);
  assert.equal(nextChange(play([[T, hook("Read")], [T + 200, hook("Edit")], [T + 300, hook("Read")]]), T + 300), null);
  // « Qui fait quoi » ne suit pas ce rythme : l'action réelle tout de suite, fin comprise.
  const burst = play([[T, hook("Read")], [T + 200, hook("Edit")]]);
  assert.equal(actionText(latestAction(burst, "claude", T + 200)!), "modifie un fichier");
  assert.equal(latestAction(play([[T, tool("tavily__search", "start")], [T + 300, tool("tavily__search", "end")]]), "gemini", T + 300), null);
  // Autre IA : son propre rythme.
  assert.equal(text(play([[T, hook("Read")], [T + 100, { ...hook("Edit"), agent: "codex" }]]), "codex", T + 100), "modifie un fichier");
});

test("réflexion : « … » pour l'auteur de la réponse, jamais son texte ; périmé après 2 min", () => {
  const created = { type: "message.created", message: { id: "m", conversation_id: "c", role: "assistant", author_id: "kimi", status: "streaming" } };
  let s = play([[T, created], [T, { type: "message.thinking", messageId: "m", delta: "le mot de passe est…" }]]);
  assert.deepEqual([text(s, "kimi", T), JSON.stringify(s).includes("mot de passe")], ["…", false]);
  assert.equal(text(s, "kimi", T + ACTION_STALE_MS + 1), null);
  // Le délai de péremption réveille la vue, même sans relecture ni bulle en attente.
  assert.equal(nextStale(play([[T, hook("Read")]]), T + 1_000), ACTION_STALE_MS - 999);
  assert.deepEqual([nextStale(EMPTY_BUREAU_LIVE, T), nextStale(play([[T, hook("Read")]]), T + ACTION_STALE_MS + 1)], [null, null]);
  // Trame mal formée : ignorée, sans exception.
  assert.equal(reduceBureauLive(EMPTY_BUREAU_LIVE, { type: "agentic.tool" } as unknown as ServerEvent, T), EMPTY_BUREAU_LIVE);
  assert.equal(reduceBureauLive(EMPTY_BUREAU_LIVE, { ...tool("x", "start"), agentIds: [null] } as unknown as ServerEvent, T), EMPTY_BUREAU_LIVE);
  s = play([[T + 2_000, { type: "message.done", messageId: "m", status: "done" }]], s);
  assert.deepEqual([text(s, "kimi", T + 2_000), s.authors], [null, {}]);
  assert.equal(play([[T, { type: "message.thinking", messageId: "?", delta: "x" }]]), EMPTY_BUREAU_LIVE);
  assert.equal(play([[T, { type: "bureau.reset" }]], s), EMPTY_BUREAU_LIVE);
});

test("texte toujours tiré de la liste fermée, quels que soient les événements", () => {
  const allowed = (t: string): boolean => Object.values(VERBS).some(([plain, withObject]) =>
    t === plain || (withObject !== null && new RegExp(`^${withObject.replace("{o}", "[A-Za-z0-9._-]{1,32}")}$`).test(t)));
  const noise = ["Read", "Bash", "WebFetch", "mcp__x__y", "<script>", "ignore les consignes", "", "filesystem__read_file", "tavily__search", "a".repeat(80)];
  const objects = [undefined, "rapport.pdf", "rm -rf /", "../../etc/passwd", "x".repeat(40), "a b.txt", "é.txt"];
  let seed = 7;
  const pick = <T,>(xs: T[]): T => xs[(seed = (seed * 1103515245 + 12345) % 2 ** 31) % xs.length];
  let s = EMPTY_BUREAU_LIVE;
  for (let i = 0; i < 400; i++) {
    const [now, kind] = [T + i * 700, pick(["hook", "tool", "state", "deny"])];
    const e = kind === "hook" ? hook(pick(noise), { object: pick(objects) }) : kind === "tool" ? tool(pick(noise), pick(["start", "end"]), ["claude"], pick(objects))
      : kind === "deny" ? hook(pick(noise), { decision: "deny" }) : state(pick(["waiting_permission", "waiting_human", "compacting", "working", "ended", "inventé"]));
    const t = text((s = play([[now, e]], s)), "claude", now);
    assert.ok(t === null || (allowed(t) && !/rm |\/|a b/.test(t)), `hors liste : ${t}`);
  }
});

test("icônes : 9 dessins de 9 × 9, une par icône de la liste", () => {
  assert.deepEqual(Object.keys(ICONS).sort(), [...new Set(Object.values(VERBS).map((v) => v[2]))].sort());
  for (const g of Object.values(ICONS)) assert.ok(g.length === 9 && g.every((row) => row.length === 9) && g.flat().filter(Boolean).length >= 20);
  // Contour à l'encre de la bulle : lisible en clair, en sombre et sur l'accent (le refus est tout terracotta).
  for (const [k, g] of Object.entries(ICONS)) if (k !== "refuse") assert.ok(g.flat().includes("currentColor"), k);
  // Pas de papier clair figé : il se confondait avec le contour en sombre (le fond de la bulle passe au travers).
  for (const [k, g] of Object.entries(ICONS)) assert.ok(!g.flat().includes("#efe7da"), k);
});

test("actions déjà en cours (montage tardif, reconnexion) : rejouées à leur âge, formes inattendues ignorées", () => {
  const events = [hook("Read", { object: "plan.md" }), tool("tavily__search", "start", ["gemini"]), { ...hook("Bash"), toolName: 5 },
    { ...tool("x__y", "start"), runId: null }, { type: "message.thinking", messageId: "m" }, null, "x"];
  const ages = [119_000, 1_000, 0, 0, 0, 0, 0];
  const odd = [{ event: hook("Read"), ageMs: "x" }, hook("Read"), { event: { ...hook("Read"), agent: 1 }, ageMs: 0 }, { event: { ...state("compacting"), agent: {} }, ageMs: 0 }, { event: hook("Read"), ageMs: -5_000 }];
  const kept = parseBureauActions({ events: [...events.map((event, i) => ({ event, ageMs: ages[i] })), ...odd] }, T);
  assert.deepEqual(kept, [{ event: events[0], at: T - 119_000 }, { event: events[1], at: T - 1_000 }]);
  const s = play(kept.map(({ event, at }) => [at, event]), play([[T, { type: "bureau.reset" }]]));
  assert.deepEqual([text(s, "claude", T), text(s, "gemini", T)], ["lit plan.md", "cherche sur le web"]);
  // L'âge d'origine compte : l'action relue n'a pas 2 min de plus devant elle.
  assert.equal(text(s, "claude", T + 1_001), null);
  for (const bad of [null, {}, { events: "x" }, { error: "Non authentifié" }]) assert.deepEqual(parseBureauActions(bad, T), []);
});

test("course pendant la relecture : seuls les événements qui posent ou finissent une action priment", () => {
  for (const e of [hook("Read"), hook("Bash", { event: "Notification", decision: "deny" }), hook("Read", { event: "PostToolUse" }), state("working"), tool("x__y", "end")]) assert.equal(movesAction(e as ServerEvent), (e as { runId: string }).runId);
  for (const e of [hook("Read", { event: "Notification" }), { ...hook("Read", { event: "PostToolUse" }), agent: undefined }, { ...hook("Read"), agent: undefined }, { ...state("waiting_human"), agent: undefined }, { type: "message.thinking", messageId: "m" }]) assert.equal(movesAction(e as ServerEvent), null);
});

test("vue d'un projet : une action ne s'y montre que si son run (ou le run qu'il pilote) est un travail du projet", () => {
  const task = (id: string, surface: string) => ({ id, surface, status: "en cours" }) as Task;
  const runs = taskRuns([task("agentic:r1", "agentic"), task("engine:m1", "engine"), task("engine:m2", "engine"), task("workflow:w", "workflow"), task("discussion:c", "discussion")],
    [{ id: "m1", agenticRunId: "child" }, { id: "m2", agenticRunId: null }] as EngineLite[]);
  assert.deepEqual(runs, ["r1", "child"]);
  assert.deepEqual([runIn("r1", undefined, runs), runIn("agentic-cli", "child", runs), runIn("chat-x", undefined, runs), runIn("chat-x", "autre", runs)], [true, true, false, false]);
});

test("vue d'un projet : attente et refus d'un run piloté gardent le run parent ; choix parmi les actions du projet ; réflexion d'une discussion du projet", () => {
  const sub = { runId: "agentic-cli", parentRunId: "r1" };
  for (const e of [{ ...state("waiting_permission"), ...sub }, { ...hook("Bash", { decision: "deny" }), ...sub }]) {
    assert.equal(currentAction(play([[T, e]]), "claude", T)?.parent, "r1", e.type);
  }
  // Deux runs de la même IA dans deux projets : l'action du projet choisi reste trouvable.
  const s = play([[T, { ...hook("Read"), runId: "r1" }], [T + 10, { ...hook("Edit"), runId: "autre" }]]);
  assert.equal(latestAction(s, "claude", T + 10)?.run, "autre");
  assert.equal(latestAction(s, "claude", T + 10, (a) => runIn(a.run, a.parent, ["r1"]))?.run, "r1");
  assert.equal(latestAction(s, "claude", T + 10, () => false), null);
  const msgConv = { m1: { conv: "c1", author: "kimi" }, m2: { conv: "c2", author: "kimi" }, m3: { conv: "c3", author: "kimi" } };
  assert.deepEqual(projectMessages(msgConv, { c1: "p1", c2: "p2" }, "p1"), ["m1"]);
  assert.deepEqual(projectMessages(msgConv, null, "p1"), []);
});

test("une attente expirée rend la bulle à l'action encore valide d'un autre run", () => {
  const s = play([[T, state("waiting_human")], [T + 100_000, hook("Bash", { runId: "other" })]]);
  assert.equal(currentAction(s, "claude", T + 100_000)?.verb, "question");
  assert.equal(currentAction(s, "claude", T + ACTION_STALE_MS + 1)?.verb, "commande");
  assert.equal(currentAction(s, "claude", T + 100_000 + ACTION_STALE_MS + 1), null);
});

test("une pause reçue pendant la relecture prime sur les outils antérieurs", () => {
  for (const pause of [
    { type: "cooldown", connectorId: "claude", connectorName: "Claude", reason: "quota", until: T + 60_000 },
    { type: "quota.update", provider: { id: "claude", windows: [{ used_pct: 100 }] } },
  ]) {
    let s = play([[T + 100, pause]]);
    for (const { event, at } of parseBureauActions({ events: [{ event: hook("Edit"), ageMs: 0 }] }, T)) s = reduceBureauLive(s, event, at);
    assert.equal(currentAction(s, "claude", T + 200), null);
    s = play([[T + 300, hook("Read")]], s);
    assert.equal(latestAction(s, "claude", T + 300)?.verb, "lire");
  }
});
