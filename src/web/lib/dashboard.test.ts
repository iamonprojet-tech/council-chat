import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { Routine, RoutineRun } from "./api.ts";
import {
  aiFamily, applyQuotaUpdate, buildProjects, buildTasks, creditRow, creditRows, creditSummary,
  filterCounts, filterTasks, finishedOvernight, formatDuration, formatMoney, formatNumber, formatPct,
  lastMissionLabel, loadDashboard, needsYou, withEnginePhase, withQuotaUpdate, readFast, readSlow, assemble, overnightStart, parisDay, parisTimeLabel, parisToUtc, parseUsageQuotas,
  progressLabel, projectTasksLabel, routinesToday, spendWeek, spentLabel, costLabel, measuredCost, TASK_FILTERS, taskStateLabel,
  typo, whenLabel, NBSP, NNBSP, PROJECTS_LIMIT, isProviderQuota, ROUTINES_PROBED, RUNS_LIMIT, WORKFLOWS_LIMIT, PENDING_SLOW, slowWithQuotaUpdate,
  type AgenticRunInput, type DashboardClient, type DashProject, type DashTask, type LifecycleInput,
  type MissionInput, type ProviderQuotaInput, type UsageQuotasInput, type WorkflowInput,
} from "./dashboard.ts";
import type { Day, DayItem } from "./my_day.ts";

/** `~` = espace insécable, `^` = espace fine insécable : les attentes restent lisibles. */
const t = (s: string): string => s.replace(/~/g, NBSP).replace(/\^/g, NNBSP);
const at = (iso: string): number => Date.parse(iso);
/** Mercredi 14 octobre 2026, 8 h 12 à Paris (CEST, UTC+2). */
const NOW = at("2026-10-14T06:12:00Z");
const ago = (min: number, now = NOW): string => new Date(now - min * 60_000).toISOString();

describe("typographie et nombres", () => {
  it("typo : insécables avant : ; ? ! % », après «, unités, apostrophe courbe, idempotente", () => {
    const raw = "Semaine : 38 % restant ; prêt ? oui ! « carrelage » à 19 h 30, 5 h, 4 min, 2 j, 3 $, 4 €, 5 £ n'est pas";
    const out = typo(raw);
    assert.equal(out, t("Semaine~: 38~% restant~; prêt~? oui~! «~carrelage~» à 19~h~30, 5~h, 4~min, 2~j, 3~$, 4~€, 5~£ n’est pas"));
    assert.equal(typo(out), out);
    assert.equal(typo("10:30, http://x, 3 heures, 5 hommes"), "10:30, http://x, 3 heures, 5 hommes");
    assert.equal(typo(t("1^410 %")), t("1^410~%"));
  });

  it("formatNumber : milliers en fine insécable, virgule décimale, vrai signe moins", () => {
    assert.equal(formatNumber(1410), t("1^410"));
    assert.equal(formatNumber(1234567.891, 2), t("1^234^567,89"));
    assert.equal(formatNumber(3.2, 2), "3,20");
    assert.equal(formatNumber(-2, 2), "−2,00");
    assert.equal(formatNumber(-0.001, 2), "0,00");
    assert.equal(formatNumber(999), "999");
  });

  it("formatMoney : symbole selon la devise, jamais converti, un positif minuscule n'est pas zéro", () => {
    assert.equal(formatMoney(11.8, "EUR"), t("11,80~€"));
    assert.equal(formatMoney(6.8), t("6,80~$"));
    assert.equal(formatMoney(5, "GBP"), t("5,00~£"));
    assert.equal(formatMoney(12.4, "CNY"), t("12,40~CNY"));
    assert.equal(formatMoney(0.003), t("moins de 0,01~$"));
    assert.equal(formatMoney(0), t("0,00~$"));
    assert.equal(formatMoney(1410.5), t("1^410,50~$"));
  });

  it("formatPct : arrondi, un reste minuscule n'affiche jamais 0 %", () => {
    assert.equal(formatPct(59), t("59~%"));
    assert.equal(formatPct(58.6), t("59~%"));
    assert.equal(formatPct(0.3), t("moins de 1~%"));
    assert.equal(formatPct(0), t("0~%"));
    assert.equal(formatPct(100), t("100~%"));
  });

  it("formatDuration : minutes, heures, jours ; négatif ou < 1 min", () => {
    assert.equal(formatDuration(30_000), t("moins d’1~min"));
    assert.equal(formatDuration(-5_000), t("moins d’1~min"));
    assert.equal(formatDuration(6 * 60_000), t("6~min"));
    assert.equal(formatDuration(60 * 60_000), t("1~h"));
    assert.equal(formatDuration(119 * 60_000), t("1~h"));
    assert.equal(formatDuration(2 * 86_400_000 + 5), t("2~j"));
  });
});

describe("heure de Paris", () => {
  it("parisToUtc : été, hiver, changements d'heure, jours hors bornes", () => {
    assert.equal(parisToUtc(2026, 10, 14, 8, 12), NOW);
    assert.equal(parisToUtc(2026, 10, 24, 20), at("2026-10-24T18:00:00Z"));
    assert.equal(parisToUtc(2026, 10, 25, 0), at("2026-10-24T22:00:00Z"));
    assert.equal(parisToUtc(2026, 10, 25, 20), at("2026-10-25T19:00:00Z"));
    assert.equal(parisToUtc(2026, 10, 26, 0), at("2026-10-25T23:00:00Z"));
    assert.equal(parisToUtc(2026, 3, 29, 0), at("2026-03-28T23:00:00Z"));
    assert.equal(parisToUtc(2026, 3, 30, 0), at("2026-03-29T22:00:00Z"));
    assert.equal(parisToUtc(2026, 10, 32, 0), at("2026-10-31T23:00:00Z"));
    assert.equal(parisToUtc(2026, 1, 0, 20), at("2025-12-31T19:00:00Z"));
  });

  it("parisDay : 24 h d'ordinaire, 25 h le 25 octobre, 23 h le 29 mars", () => {
    assert.deepEqual(parisDay(NOW), { start: at("2026-10-13T22:00:00Z"), end: at("2026-10-14T22:00:00Z") });
    const fall = parisDay(at("2026-10-25T12:00:00Z"));
    assert.deepEqual(fall, { start: at("2026-10-24T22:00:00Z"), end: at("2026-10-25T23:00:00Z") });
    assert.equal((fall.end - fall.start) / 3600_000, 25);
    const spring = parisDay(at("2026-03-29T12:00:00Z"));
    assert.equal((spring.end - spring.start) / 3600_000, 23);
    // Une minute avant et à minuit, heure de Paris.
    assert.equal(parisDay(at("2026-10-14T21:59:00Z")).start, at("2026-10-13T22:00:00Z"));
    assert.equal(parisDay(at("2026-10-14T22:00:00Z")).start, at("2026-10-14T22:00:00Z"));
  });

  it("parisTimeLabel : « 8 h 12 », « 19 h », « 0 h », heure ambiguë du 25 octobre", () => {
    assert.equal(parisTimeLabel(NOW), t("8~h~12"));
    assert.equal(parisTimeLabel(at("2026-10-14T17:00:00Z")), t("19~h"));
    assert.equal(parisTimeLabel(at("2026-10-13T22:00:00Z")), t("0~h"));
    assert.equal(parisTimeLabel(at("2026-10-14T07:05:00Z")), t("9~h~05"));
    assert.equal(parisTimeLabel(at("2026-10-25T00:30:00Z")), t("2~h~30"));
    assert.equal(parisTimeLabel(at("2026-10-25T01:30:00Z")), t("2~h~30"));
  });

  it("whenLabel : aujourd'hui, demain, jour de semaine, date ; minuit et changement d'heure", () => {
    assert.equal(whenLabel(at("2026-10-14T17:00:00Z"), NOW), t("à 19~h"));
    assert.equal(whenLabel(at("2026-10-15T18:00:00Z"), NOW), t("demain à 20~h"));
    assert.equal(whenLabel(at("2026-10-17T07:00:00Z"), NOW), t("samedi à 9~h"));
    assert.equal(whenLabel(at("2026-10-19T07:00:00Z"), NOW), t("lundi à 9~h"));
    assert.equal(whenLabel(at("2026-10-21T07:00:00Z"), NOW), t("le 21 octobre à 9~h"));
    assert.equal(whenLabel(at("2026-11-01T08:00:00Z"), NOW), t("le 1er novembre à 9~h"));
    assert.equal(whenLabel(at("2026-10-13T07:00:00Z"), NOW), t("le 13 octobre à 9~h"));
    assert.equal(whenLabel(at("2026-10-14T22:00:00Z"), at("2026-10-14T21:59:00Z")), t("demain à 0~h"));
    // 25 octobre : 24 h UTC plus tard tombent encore le même jour de Paris.
    assert.equal(whenLabel(at("2026-10-25T22:30:00Z"), at("2026-10-24T22:30:00Z")), t("à 23~h~30"));
  });
});

describe("aiFamily", () => {
  it("connecteurs et modèles vers une clé d'avatar ; simulation et inconnus : null", () => {
    const cases: Array<[string, string | null]> = [
      ["claude", "claude"], ["opus", "claude"], ["anthropic/claude-opus-5", "claude"],
      ["codex", "codex"], ["openai/gpt-5", "codex"], ["gemini", "gemini"], ["google/gemini-3-pro", "gemini"],
      ["kimi", "kimi"], ["moonshot_api", "kimi"], ["deepseek_api", "deepseek"], ["deepseek/deepseek-chat", "deepseek"],
      ["grok_api", "grok"], ["x-ai/grok-4", "grok"], ["glm_api", "glm"], ["qwen_api", "qwen"],
      ["mistral_api", "mistral"], ["minimax", "minimax"], ["llama_api", "llama"], ["boby-local", "locale"],
      ["simulation:local", null], ["perplexity", null], ["mock", null],
    ];
    for (const [input, expected] of cases) assert.equal(aiFamily(input), expected, input);
  });
});

// --- Tâches ------------------------------------------------------------------

const agentic = (o: Partial<AgenticRunInput> & { id: string }): AgenticRunInput => ({
  goal: "Objectif", model: "opus", status: "running", iterations: 0, tool_calls: 0,
  created_at: ago(1), updated_at: ago(1), agent_ids: [], ...o,
});
const mission = (o: Partial<MissionInput> & { id: string }): MissionInput => ({
  goal: "Mission", status: "executing", phase: "execute", project_id: null, project_name: null,
  agentic_run_id: null, conversation_id: "c1", created_at: ago(1), updated_at: ago(1), agent_ids: [], ...o,
});
const workflow = (o: Partial<WorkflowInput> & { id: string }): WorkflowInput => ({
  title: "Workflow", goal: "But", status: "running", current_step: 0,
  dag: [{ description: "Un" }, { description: "Deux" }, { description: "Trois" }, { description: "Quatre" }],
  cost_usd: 0, confirm_id: null, created_at: ago(10), started_at: ago(5), agent_ids: [], ...o,
});
const routine = (o: Partial<Routine> & { id: string }): Routine => ({
  name: "Routine", cron: "0 8 * * *", tz: "Europe/Paris",
  action: { kind: "council_prompt", prompt: "p", agents: ["claude", "codex"] },
  deliverTelegram: false, deliverPush: false, enabled: true, nextRunAt: null, lastRunAt: null,
  createdAt: ago(10_000), updatedAt: ago(10_000), ...o,
});
const routineRun = (o: Partial<RoutineRun> & { id: string }): RoutineRun => ({
  routineId: "r", trigger: "schedule", status: "running", startedAt: ago(2), finishedAt: null, output: null, error: null, ...o,
});

describe("buildTasks", () => {
  const tasks = buildTasks({
    agentic: [
      agentic({ id: "a1", goal: "  Rédiger\n le devis  ", iterations: 3, tool_calls: 1, created_at: ago(6), agent_ids: ["claude"] }),
      agentic({ id: "a2", status: "needs_confirm", model: "anthropic/claude-opus-5", updated_at: ago(60), conversation_id: "c9", cost_usd: 0.05, cost_kind: "estimated" }),
      agentic({ id: "a3", model: "openai/gpt-5" }),
      agentic({ id: "a4", status: "done" }),
      agentic({ id: "a5", goal: "", model: "simulation:local", iterations: 1, tool_calls: 2, created_at: "pas une date" }),
    ],
    missions: [
      mission({ id: "m1", goal: "Poser la cuisine", project_id: "p1", project_name: "Cuisine Garnier", agentic_run_id: "a3", created_at: ago(4), cost_usd: 0.12, cost_kind: "estimated", agent_ids: ["gemini", "codex"] }),
      mission({ id: "m2", status: "awaiting_plan_approval", phase: "plan", updated_at: ago(35), created_at: ago(90) }),
      mission({ id: "m3", status: "planning", phase: null, project_id: "p2", project_name: null, agentic_run_id: "absent" }),
    ],
    workflows: [
      workflow({ id: "w1", current_step: 2, started_at: ago(3), agent_ids: ["kimi"] }),
      workflow({ id: "w2", status: "paused", confirm_id: "k", current_step: 1, started_at: ago(20) }),
      workflow({ id: "w3", status: "paused", current_step: 9, started_at: ago(15), cost_usd: 0.3 }),
      workflow({ id: "w4", status: "pending_approval", started_at: null, created_at: ago(50) }),
      workflow({ id: "w5", status: "done" }),
      workflow({ id: "w6", title: "", goal: "Relire la PR", dag: [], cost_usd: 0.42, cost_kind: "real", current_step: -1 }),
      workflow({ id: "w7", status: "expired" }),
    ],
    routines: [
      { routine: routine({ id: "r1", name: "Revue du matin" }), runs: [routineRun({ id: "rr1", startedAt: ago(2), costUsd: 0.06, costKind: "estimated" }), routineRun({ id: "rr2", status: "ok" })] },
      { routine: routine({ id: "r2", action: { kind: "notify", text: "x" } }), runs: [routineRun({ id: "rr3", startedAt: new Date(NOW + 60_000).toISOString() })] },
    ],
    workflowProjects: new Map([["w1", { id: "p3", name: "Salle de bain Perrin" }]]),
  }, NOW);
  const byId = new Map(tasks.map((x) => [x.id, x]));

  it("unifie quatre sources, déduplique le run agentique d'une mission, ignore les terminés", () => {
    assert.deepEqual(tasks.map((x) => x.id).sort(), [
      "agentic:a1", "agentic:a2", "agentic:a5", "mission:m1", "mission:m2", "mission:m3",
      "routine:rr1", "routine:rr3", "workflow:w1", "workflow:w2", "workflow:w3", "workflow:w4", "workflow:w6",
    ]);
  });

  it("trie : ce qui attend d'abord (le plus ancien en tête), puis pause, puis en cours", () => {
    assert.deepEqual(tasks.map((x) => x.state), [
      "wait", "wait", "wait", "wait", "paused", "running", "running", "running", "running", "running", "running", "running", "running",
    ]);
    assert.deepEqual(tasks.slice(0, 4).map((x) => x.id), ["agentic:a2", "workflow:w4", "mission:m2", "workflow:w2"]);
    assert.equal(tasks.at(-1)!.since_ms, 0);
  });

  it("run agentique : titre nettoyé, IA, itérations sans pourcentage, coût inconnu", () => {
    assert.deepEqual(byId.get("agentic:a1"), {
      id: "agentic:a1", kind: "agentic", title: "Rédiger le devis", ais: ["claude"], state: "running",
      step: { label: "3 itérations, 1 appel d’outil", pct: null }, since_ms: 6 * 60_000, cost_usd: null,
      open: { nav: "agentic-runs", id: "a1" },
    });
    const a2 = byId.get("agentic:a2")!;
    assert.equal(a2.step, undefined);
    assert.equal(a2.since_ms, 60 * 60_000);
    assert.deepEqual(a2.open, { nav: "agentic-runs", id: "a2", conversation_id: "c9" });
    assert.deepEqual([a2.cost_usd, a2.cost_estimated], [0.05, true]);
    assert.deepEqual(a2.ais, [], "IA enregistrées par le serveur, jamais déduites du modèle");
    const a5 = byId.get("agentic:a5")!;
    assert.equal(a5.title, "Run agentique");
    assert.deepEqual(a5.ais, []);
    assert.equal(a5.since_ms, 0);
    assert.equal(a5.step?.label, "1 itération, 2 appels d’outils");
  });

  it("mission : projet, IA enregistrées (plusieurs), étape de phase, attente du plan", () => {
    assert.deepEqual(byId.get("mission:m1"), {
      id: "mission:m1", kind: "mission", title: "Poser la cuisine", project_id: "p1", project: "Cuisine Garnier",
      ais: ["gemini", "codex"], state: "running", step: { label: "exécution, étape 2 sur 5", pct: 20 },
      since_ms: 4 * 60_000, cost_usd: 0.12, cost_estimated: true, open: { nav: "engine-runs", id: "m1", conversation_id: "c1" },
    });
    const m2 = byId.get("mission:m2")!;
    assert.equal(m2.state, "wait");
    assert.equal(m2.step, undefined);
    assert.equal(m2.since_ms, 35 * 60_000);
    assert.equal(m2.project, undefined);
    const m3 = byId.get("mission:m3")!;
    assert.equal(m3.step, undefined);
    assert.equal(m3.project, "Projet");
    assert.deepEqual(m3.ais, []);
  });

  it("workflow : étape courante, accord, pause, proposition, coût non suivi = null", () => {
    assert.deepEqual(byId.get("workflow:w1"), {
      id: "workflow:w1", kind: "workflow", title: "Workflow", project_id: "p3", project: "Salle de bain Perrin",
      ais: ["kimi"], state: "running", step: { label: "étape 3 sur 4", pct: 50 }, since_ms: 3 * 60_000,
      cost_usd: null, open: { nav: "workflows", id: "w1" },
    });
    assert.equal(byId.get("workflow:w2")!.state, "wait");
    assert.deepEqual(byId.get("workflow:w2")!.step, { label: "étape 2 sur 4", pct: 25 });
    assert.equal(byId.get("workflow:w3")!.state, "paused");
    assert.deepEqual(byId.get("workflow:w3")!.step, { label: "étape 4 sur 4", pct: 100 });
    assert.equal(byId.get("workflow:w3")!.cost_usd, null, "montant sans nature : non mesuré");
    const w4 = byId.get("workflow:w4")!;
    assert.equal(w4.step, undefined);
    assert.equal(w4.since_ms, 50 * 60_000);
    assert.deepEqual(w4.open, { nav: "proposals", id: "w4" });
    const w6 = byId.get("workflow:w6")!;
    assert.equal(w6.title, "Relire la PR");
    assert.equal(w6.step, undefined);
    assert.deepEqual([w6.cost_usd, w6.cost_estimated], [0.42, false]);
  });

  it("routine : seules les exécutions running, IA du council, ouverture des routines", () => {
    assert.deepEqual(byId.get("routine:rr1"), {
      id: "routine:rr1", kind: "routine", title: "Revue du matin", ais: ["claude", "codex"], state: "running",
      since_ms: 2 * 60_000, cost_usd: 0.06, cost_estimated: true, open: { nav: "routines", id: "r1" },
    });
    assert.deepEqual(byId.get("routine:rr3")!.ais, []);
  });

  it("mission dont le run agentique attend un accord : la mission attend, on ouvre le run", () => {
    const [m] = buildTasks({
      agentic: [agentic({ id: "a6", status: "needs_confirm", created_at: ago(40), updated_at: ago(12) })],
      missions: [mission({ id: "m4", agentic_run_id: "a6", created_at: ago(45), conversation_id: "c4" })],
    }, NOW);
    assert.equal(m!.state, "wait");
    assert.equal(m!.step, undefined);
    assert.equal(m!.since_ms, 12 * 60_000);
    assert.deepEqual(m!.open, { nav: "agentic-runs", id: "a6", conversation_id: "c4" });
  });

  it("titre trop long tronqué, sources absentes ou nulles : liste vide", () => {
    const long = buildTasks({ agentic: [agentic({ id: "x", goal: "a".repeat(200) })] }, NOW)[0]!;
    assert.equal(long.title.length, 140);
    assert.ok(long.title.endsWith("…"));
    assert.deepEqual(buildTasks({}, NOW), []);
    assert.deepEqual(buildTasks({ agentic: null, missions: null, workflows: null, routines: null }, NOW), []);
  });
});

describe("filtres", () => {
  const mk = (id: string, state: DashTask["state"]): DashTask =>
    ({ id, kind: "agentic", title: id, ais: [], state, since_ms: 0, cost_usd: null, open: { nav: "agentic-runs", id } });
  const list = [mk("a", "wait"), mk("b", "running"), mk("c", "paused"), mk("d", "error"), mk("e", "running")];

  it("Tout / En cours / M’attend : partition exacte et compteurs", () => {
    assert.deepEqual(TASK_FILTERS.map((f) => f.label), ["Tout", "En cours", "M’attend"]);
    assert.deepEqual(filterTasks(list, "all").map((x) => x.id), ["a", "b", "c", "d", "e"]);
    assert.notEqual(filterTasks(list, "all"), list);
    assert.deepEqual(filterTasks(list, "running").map((x) => x.id), ["b", "e"]);
    assert.deepEqual(filterTasks(list, "mine").map((x) => x.id), ["a", "c", "d"]);
    assert.deepEqual(filterCounts(list), { all: 5, running: 2, mine: 3 });
    assert.deepEqual(filterCounts([]), { all: 0, running: 0, mine: 0 });
    assert.equal(needsYou("running"), false);
    assert.equal(needsYou("paused"), true);
  });

  it("taskStateLabel : une demande sans réponse depuis plus de 30 jours est signalée périmée", () => {
    assert.match(taskStateLabel({ ...list[0]!, since_ms: 137 * 86_400_000 }), /depuis longtemps/);
  });
  it("taskStateLabel : accord, pause, erreur, étape ou « en cours »", () => {
    assert.equal(taskStateLabel(list[0]!), "attend votre accord");
    assert.equal(taskStateLabel(list[2]!), "en pause");
    assert.equal(taskStateLabel(list[3]!), "en erreur");
    assert.equal(taskStateLabel(list[1]!), "en cours");
    assert.equal(taskStateLabel({ ...list[1]!, step: { label: "étape 2 sur 4", pct: 25 } }), "étape 2 sur 4");
  });
});

// --- Projets -----------------------------------------------------------------

describe("run agentique lancé seul", () => {
  it("son conversation_id synthétique (agentic:…) n'est pas une conversation à ouvrir", () => {
    const [task] = buildTasks({ agentic: [agentic({ id: "a1", conversation_id: "agentic:1234" })] }, NOW);
    assert.deepEqual(task?.open, { nav: "agentic-runs", id: "a1" });
  });

  it("conversation_id non textuel (version décalée) : source illisible, pas d'exception", async () => {
    const { client } = fakeClient({ agenticRuns: async () => ({ ok: true, runs: [{ ...agentic({ id: "a1" }), conversation_id: 42 }] }) });
    assert.deepEqual((await loadDashboard(client, NOW)).tasks?.missing, ["agentic"]);
  });

  it("agent_ids absent ou mal formé (version décalée) : source illisible, jamais une IA inventée", async () => {
    const { client } = fakeClient({
      activeEngineRuns: async () => ({ ok: true, runs: [{ ...mission({ id: "m1" }), agent_ids: undefined }] }),
      workflows: async () => ({ ok: true, workflows: [{ ...workflow({ id: "w1" }), agent_ids: ["kimi", 3] }] }),
    });
    assert.deepEqual((await loadDashboard(client, NOW)).tasks?.missing, ["missions", "workflows"]);
  });
});

describe("index explicites du DAG (propositions numérotées depuis 1)", () => {
  const wf = workflow({ id: "w1", current_step: 2, dag: [{ index: 1, description: "Trier" }, { index: 2, description: "Renommer" }] });
  it("tâche : étape 2 sur 2 à moitié, pas 100 %", () => {
    assert.deepEqual(buildTasks({ workflows: [wf] }, NOW)[0]?.step, { label: "étape 2 sur 2", pct: 50 });
  });
  it("projet : 1 sur 2, prochaine étape Renommer", () => {
    const p = buildProjects([{ id: "p1", name: "P" }], new Map([["p1", { last_workflow: wf, latest_mission: null }]]), []).items[0]!;
    assert.deepEqual([p.progress, p.next], [{ done: 1, total: 2 }, "Renommer"]);
  });
});

describe("buildProjects", () => {
  const steps = (n: number): Array<{ description?: string }> =>
    Array.from({ length: n }, (_, i) => ({ description: i === 6 ? "  Pose le\n12 novembre " : `Étape ${i + 1}` }));
  const lc = (o: Partial<LifecycleInput>): LifecycleInput => ({ last_workflow: null, latest_mission: null, ...o });
  const projects = Array.from({ length: 10 }, (_, i) => ({ id: `p${i + 1}`, name: `Projet ${i + 1}` }));
  const lifecycles = new Map<string, LifecycleInput | null>([
    ["p1", lc({ last_workflow: workflow({ id: "w1", dag: steps(9), current_step: 6 }) })],
    ["p2", lc({ last_workflow: workflow({ id: "w2", status: "done", dag: steps(5), current_step: 3 }), spent_usd: 0.58, spent_kind: "real" })],
    ["p3", lc({ latest_mission: { id: "m", status: "executing", phase: "verify" } })],
    ["p4", lc({ latest_mission: { id: "m", status: "done", phase: "execute" } })],
    ["p5", lc({ latest_mission: { id: "m", status: "awaiting_plan_approval", phase: "plan" } })],
    ["p6", null],
    ["p7", lc({ latest_mission: { id: "m", status: "error", phase: null } })],
    ["p8", lc({ last_workflow: workflow({ id: "w8", dag: [], cost_usd: 1.2 }), latest_mission: { id: "m", status: "done", phase: "deliver" }, spent_usd: 1.2, spent_kind: null })],
    ["p9", lc({ last_workflow: workflow({ id: "w9", status: "paused", dag: steps(3), current_step: 7 }), spent_usd: 0.3, spent_kind: "estimated" })],
  ]);
  const task = (id: string, project_id: string, state: DashTask["state"]): DashTask =>
    ({ id, kind: "mission", title: id, project_id, ais: [], state, since_ms: 0, cost_usd: null, open: { nav: "engine-runs", id } });
  const tasks = [task("t1", "p1", "running"), task("t2", "p1", "wait"), task("t3", "p1", "paused"), task("t4", "p3", "running")];
  const { items, total } = buildProjects(projects, lifecycles, tasks);
  const by = new Map(items.map((p) => [p.id, p]));

  it("au plus 8 projets, total réel", () => {
    assert.equal(PROJECTS_LIMIT, 8);
    assert.equal(items.length, 8);
    assert.equal(total, 10);
    assert.equal(buildProjects(projects, lifecycles, [], 2).items.length, 2);
    assert.deepEqual(buildProjects([], new Map(), []), { items: [], total: 0 });
  });

  it("avancement du dernier workflow, prochaine étape, tâches du projet", () => {
    assert.deepEqual(by.get("p1"), {
      id: "p1", name: "Projet 1", progress: { done: 6, total: 9 }, running: 1, waiting: 2,
      next: "Pose le 12 novembre", spent_usd: null, spent_estimated: false, last_mission: null,
    });
    assert.deepEqual(by.get("p2")!.progress, { done: 5, total: 5 });
    assert.equal(by.get("p2")!.next, null);
    assert.deepEqual([by.get("p2")!.spent_usd, by.get("p2")!.spent_estimated], [0.58, false]);
  });

  it("sinon phase de la mission ; sinon avancement inconnu", () => {
    assert.deepEqual(by.get("p3")!.progress, { done: 2, total: 5 });
    assert.equal(by.get("p3")!.running, 1);
    assert.equal(by.get("p3")!.spent_usd, null);
    assert.deepEqual(by.get("p4")!.progress, { done: 5, total: 5 });
    assert.deepEqual(by.get("p5")!.progress, { done: 0, total: 5 });
    assert.equal(by.get("p5")!.next, "Plan de mission à valider");
    assert.deepEqual(by.get("p6"), { id: "p6", name: "Projet 6", progress: null, running: 0, waiting: 0, next: null, spent_usd: null, spent_estimated: false, last_mission: null });
    assert.equal(by.get("p3")!.last_mission, t("Dernière mission~: exécution"));
    assert.equal(by.get("p5")!.last_mission, t("Dernière mission~: plan à valider"));
    assert.equal(by.get("p7")!.progress, null);
    // Workflow vide : on retombe sur la mission ; montant du projet sans nature = non mesuré.
    assert.deepEqual(by.get("p8")!.progress, { done: 5, total: 5 });
    assert.equal(by.get("p8")!.spent_usd, null);
  });

  it("étape courante hors bornes : bornée, pas de prochaine étape inventée", () => {
    const p9 = buildProjects([{ id: "p9", name: "  " }], lifecycles, []).items[0]!;
    assert.deepEqual(p9.progress, { done: 3, total: 3 });
    assert.equal(p9.next, null);
    assert.equal(p9.name, "Projet");
    assert.deepEqual([p9.spent_usd, p9.spent_estimated], [0.3, true]);
  });

  it("libellés : avancement, tâches, dépense", () => {
    const base: DashProject = { id: "x", name: "x", progress: null, running: 0, waiting: 0, next: null, spent_usd: null, spent_estimated: false, last_mission: null };
    assert.equal(progressLabel(base), "avancement inconnu");
    assert.equal(progressLabel({ ...base, progress: { done: 6, total: 1200 } }), t("6 sur 1^200"));
    assert.equal(projectTasksLabel(base), "aucune tâche");
    assert.equal(projectTasksLabel({ ...base, running: 2 }), "2 en cours");
    assert.equal(projectTasksLabel({ ...base, waiting: 1 }), "1 vous attend");
    assert.equal(projectTasksLabel({ ...base, running: 1, waiting: 3 }), "1 en cours, 3 vous attendent");
    assert.equal(projectTasksLabel({ ...base, running: null, waiting: null }), "tâches non lues");
    assert.equal(spentLabel(null), "non suivi");
    assert.equal(spentLabel(0.42), t("0,42~$"));
    assert.equal(costLabel(0.42), t("0,42~$"));
    assert.equal(costLabel(0.42, true), t("0,42~$ estimé"));
    assert.deepEqual(measuredCost(0, "real"), { usd: 0, estimated: false });
    assert.equal(measuredCost(-0.1, "estimated"), null, "montant négatif : invalide");
    assert.equal(measuredCost(0.1, "devine"), null);
    assert.equal(lastMissionLabel(null), null);
    assert.equal(lastMissionLabel({ last_workflow: null, latest_mission: { id: "m", status: "nouveau", phase: null } }), t("Dernière mission~: nouveau"));
  });
});

// --- Crédits -----------------------------------------------------------------

const provider = (o: Partial<ProviderQuotaInput> & { id: string }): ProviderQuotaInput => ({
  name: o.id, mode: "cle_api", windows: [], spent_today_usd: null, spent_month_usd: null,
  source: "inconnu", read_at: null, ...o,
});
const read = ago(3);

describe("creditRow", () => {
  it("abonnement Claude : la fenêtre la plus contraignante en tête, l'autre en détail", () => {
    const row = creditRow(provider({
      id: "claude", name: "Claude", mode: "abonnement", source: "releve", read_at: read,
      windows: [
        { label: "Session de 5 h", used_pct: 41, resets_at: "2026-10-14T17:00:00Z" },
        { label: "Semaine", used_pct: 62, resets_at: "2026-10-15T18:00:00Z" },
      ],
    }), NOW);
    assert.deepEqual(row, {
      id: "claude", ai: "claude", name: "Claude", plan: "abonnement", value_label: t("38~%"), pct: 38, level: "ok",
      line: t("restant cette semaine, remise à zéro demain à 20~h"),
      detail_lines: [t("Session de 5~h~: 59~% restant, remise à zéro à 19~h")],
      source_label: t("relevé il y a 3~min"),
    });
  });

  it("abonnement Codex : formule, remises gratuites du serveur en détail typographié", () => {
    const row = creditRow(provider({
      id: "codex", name: "Codex", mode: "abonnement", plan: "plus", source: "releve", read_at: ago(0.5),
      windows: [{ label: "Semaine", used_pct: 28, resets_at: "2026-10-19T07:00:00Z" }],
      detail: "Remises à zéro gratuites disponibles : 3.",
    }), NOW);
    assert.equal(row.plan, "abonnement ChatGPT Plus");
    assert.equal(row.value_label, t("72~%"));
    assert.equal(row.line, t("restant cette semaine, remise à zéro lundi à 9~h"));
    assert.deepEqual(row.detail_lines, [t("Remises à zéro gratuites disponibles~: 3.")]);
    assert.equal(row.source_label, "relevé à l’instant");
    assert.equal(row.action, undefined);
  });

  it("fenêtres : épuisé, bas, sans date de remise, libellés de fenêtre", () => {
    const empty = creditRow(provider({
      id: "claude", mode: "abonnement", plan: "max", source: "releve", read_at: read,
      windows: [{ label: "Session de 5 h", used_pct: 100, resets_at: "2026-10-14T17:00:00Z" }, { label: "Semaine (opus)", used_pct: 100, resets_at: null }],
    }), NOW);
    assert.equal(empty.plan, "abonnement Claude Max");
    assert.equal(empty.value_label, "Épuisé");
    assert.equal(empty.level, "vide");
    assert.equal(empty.pct, 0);
    assert.equal(empty.line, t("quota épuisé sur la session de 5~h, remise à zéro à 19~h"));
    assert.deepEqual(empty.detail_lines, ["Semaine (opus)\u00A0: épuisé"]);
    assert.equal(empty.action, undefined);
    const low = creditRow(provider({ id: "codex", mode: "abonnement", source: "releve", read_at: read, windows: [{ label: "7 j", used_pct: 85.4, resets_at: null }] }), NOW);
    assert.equal(low.level, "bas");
    assert.equal(low.line, t("restant sur 7~j"));
    assert.equal(low.value_label, t("15~%"));
    const odd = creditRow(provider({ id: "codex", mode: "abonnement", plan: "team_plus", source: "releve", read_at: read, windows: [{ label: "Fenêtre en cours", used_pct: 120, resets_at: "x" }, { label: "overage", used_pct: -5, resets_at: null }] }), NOW);
    assert.equal(odd.plan, "abonnement ChatGPT Team plus");
    assert.equal(odd.line, "quota épuisé sur la fenêtre en cours");
    assert.deepEqual(odd.detail_lines, [t("overage~: 100~% restant")]);
    const other = creditRow(provider({ id: "gemini", mode: "abonnement", plan: "ai_pro", source: "releve", read_at: read, windows: [{ label: "overage", used_pct: 10, resets_at: null }] }), NOW);
    assert.equal(other.plan, "abonnement Ai pro");
    assert.equal(other.line, "restant (overage)");
  });

  it("solde à zéro ou insuffisant : épuisé, Recharger", () => {
    const zero = creditRow(provider({ id: "deepseek_api", name: "DeepSeek", source: "releve", read_at: read, balance: { amount: 0, currency: "USD" } }), NOW);
    assert.deepEqual(zero, {
      id: "deepseek_api", ai: "deepseek", name: "DeepSeek", plan: "clé API", value_label: "Épuisé", pct: null, level: "vide",
      line: "crédit épuisé, rechargez pour continuer", detail_lines: [], source_label: t("relevé il y a 3~min"), action: "Recharger",
    });
    const insufficient = creditRow(provider({
      id: "deepseek_api", source: "releve", read_at: read, balance: { amount: 3.6, currency: "USD" },
      detail: "Solde insuffisant pour appeler l'API.",
    }), NOW);
    assert.equal(insufficient.value_label, t("3,60~$"));
    assert.equal(insufficient.level, "vide");
    assert.deepEqual(insufficient.detail_lines, ["Solde insuffisant pour appeler l’API."]);
    assert.equal(insufficient.action, "Recharger");
    const negative = creditRow(provider({ id: "deepseek_api", source: "releve", read_at: read, balance: { amount: -1.5, currency: "USD" } }), NOW);
    assert.equal(negative.value_label, "Épuisé");
  });

  it("solde sans plafond : montant dans sa devise, pas de pourcentage inventé", () => {
    const row = creditRow(provider({ id: "moonshot_api", name: "Moonshot", source: "releve", read_at: read, balance: { amount: 6.8, currency: "USD" } }), NOW);
    assert.equal(row.ai, "kimi");
    assert.equal(row.value_label, t("6,80~$"));
    assert.equal(row.pct, null);
    assert.equal(row.level, "ok");
    assert.equal(row.line, "de crédit restant");
    assert.equal(row.action, undefined);
    const cny = creditRow(provider({ id: "deepseek_api", source: "releve", read_at: read, balance: { amount: 12.4, currency: "CNY" }, cap_month_usd: 50 }), NOW);
    assert.equal(cny.value_label, t("12,40~CNY"));
    assert.equal(cny.pct, null);
  });

  it("solde OpenRouter plafonné : pourcentage du plafond, bas sous 20 %, Recharger", () => {
    const row = creditRow(provider({
      id: "deepseek_api", source: "releve", read_at: read, balance: { amount: 2, currency: "USD" }, cap_month_usd: 15,
      detail: "Solde de la clé OpenRouter, partagé par les IA qui passent par elle.",
    }), NOW);
    assert.equal(row.pct, (2 / 15) * 100);
    assert.equal(row.level, "bas");
    assert.equal(row.line, t("restants sur votre plafond de 15,00~$ ce mois"));
    assert.deepEqual(row.detail_lines, ["Solde de la clé OpenRouter, partagé par les IA qui passent par elle."]);
    assert.equal(row.action, "Recharger");
    const ok = creditRow(provider({ id: "deepseek_api", source: "releve", read_at: read, balance: { amount: 30, currency: "USD" }, cap_month_usd: 15 }), NOW);
    assert.equal(ok.pct, 100);
    assert.equal(ok.level, "ok");
  });

  it("dépense comptée par boby : montant du mois, niveau inconnu, Connecter si Codex est déconnecté", () => {
    const row = creditRow(provider({ id: "gemini", name: "Gemini", mode: "abonnement", source: "compte", read_at: read, spent_month_usd: 3.2, spent_today_usd: 0.4 }), NOW);
    assert.deepEqual(row, {
      id: "gemini", ai: "gemini", name: "Gemini", plan: "abonnement", value_label: t("3,20~$"), pct: null, level: "inconnu",
      line: "dépense estimée ce mois, comptée par boby", detail_lines: [t("Aujourd’hui~: 0,40~$")], source_label: "compté par boby",
    });
    const off = creditRow(provider({
      id: "codex", name: "Codex", mode: "abonnement", source: "compte", detail: "Codex n'est pas connecté sur le serveur.",
    }), NOW);
    assert.equal(off.value_label, "—");
    assert.deepEqual(off.detail_lines, ["Codex n’est pas connecté sur le serveur."]);
    assert.equal(off.action, "Connecter");
  });

  it("inconnu : jamais de chiffre, raison du serveur en détail", () => {
    const none = creditRow(provider({ id: "grok_api", name: "Grok" }), NOW);
    assert.deepEqual(none, {
      id: "grok_api", ai: "grok", name: "Grok", plan: "clé API", value_label: "—", pct: null, level: "inconnu",
      line: "solde non relevé par boby", detail_lines: [], source_label: "aucun relevé",
    });
    const failed = creditRow(provider({ id: "mistral_api", detail: "Fournisseur injoignable ou trop lent.", read_at: read }), NOW);
    assert.equal(failed.line, "relevé impossible pour le moment");
    assert.deepEqual(failed.detail_lines, ["Fournisseur injoignable ou trop lent."]);
    assert.equal(failed.source_label, "aucun relevé");
    const badDate = creditRow(provider({ id: "x", source: "releve", read_at: null, balance: { amount: 1, currency: "EUR" } }), NOW);
    assert.equal(badDate.source_label, "aucun relevé");
    assert.equal(badDate.value_label, t("1,00~€"));
  });

  it("IA locale : illimitée, gratuite, pas de quota à relever", () => {
    const row = creditRow(provider({ id: "boby-local", name: "IA locale", mode: "locale", source: "compte", detail: "Gratuite, sans limite.", spent_month_usd: 0 }), NOW);
    assert.deepEqual(row, {
      id: "boby-local", ai: "locale", name: "IA locale", plan: "modèle local", value_label: "Illimitée", pct: null, level: "ok",
      line: "gratuite, sans limite", detail_lines: [], source_label: "aucun quota à relever",
    });
  });
});

const quotas = (o: Partial<UsageQuotasInput> = {}): UsageQuotasInput => ({
  ok: true,
  providers: [provider({ id: "grok_api" }), provider({ id: "boby-local", mode: "locale" })],
  today: { spent_usd: 0.18, limit_usd: 3, limit_spent_usd: 0.25 },
  month: { spent_usd: 4.12, budget_usd: 40 },
  ...o,
});

describe("crédits : synthèse, validation, mise à jour WebSocket", () => {
  it("creditRows : une ligne par IA, dans l'ordre du serveur", () => {
    assert.deepEqual(creditRows(quotas(), NOW).map((r) => r.id), ["grok_api", "boby-local"]);
  });

  it("creditSummary : mois, jour de Paris, plafond borné au jour UTC", () => {
    assert.deepEqual(creditSummary(quotas(), NOW), {
      month_label: t("Ce mois~: 4,12~$ comptés par boby sur votre budget de 40,00~$"),
      today_label: t("Aujourd’hui~: 0,18~$"),
      cap_label: t("Plafond quotidien~: 0,25~$ sur 3,00~$, remis à zéro demain à 2~h"),
    });
    const winter = creditSummary(quotas({ today: { spent_usd: 0, limit_usd: 3, limit_spent_usd: 0 } }), at("2026-11-03T12:00:00Z"));
    assert.equal(winter.cap_label, t("Plafond quotidien~: 0,00~$ sur 3,00~$, remis à zéro demain à 1~h"));
    // 1 h 30 à Paris : la remise UTC tombe le jour même, à 2 h.
    assert.match(creditSummary(quotas(), at("2026-10-14T23:30:00Z")).cap_label!, /remis à zéro à 2\u00A0h$/);
    const bare = creditSummary(quotas({ today: { spent_usd: 0, limit_usd: null, limit_spent_usd: 0 }, month: { spent_usd: 0 } }), NOW);
    assert.equal(bare.month_label, t("Ce mois~: 0,00~$ comptés par boby"));
    assert.equal(bare.cap_label, null);
  });

  it("parseUsageQuotas : erreurs et formats inattendus refusés, IA invalides écartées", () => {
    assert.equal(parseUsageQuotas(null), null);
    assert.equal(parseUsageQuotas({ error: "unauthorized", httpStatus: 401 }), null);
    assert.equal(parseUsageQuotas({ ...quotas(), ok: false }), null);
    assert.equal(parseUsageQuotas({ ...quotas(), providers: "x" }), null);
    assert.equal(parseUsageQuotas({ ...quotas(), today: null }), null);
    assert.equal(parseUsageQuotas({ ...quotas(), month: [] }), null);
    const parsed = parseUsageQuotas({ ...quotas(), providers: [provider({ id: "a" }), { id: 1 }, null, { id: "b", name: "b" }] });
    assert.deepEqual(parsed?.providers.map((p) => p.id), ["a"]);
    const win = { label: "Semaine", used_pct: 10, resets_at: null };
    const skewed = parseUsageQuotas({ ...quotas(), providers: [
      provider({ id: "ok", windows: [win] }),
      { ...provider({ id: "w-null" }), windows: [null] },
      { ...provider({ id: "w-pct" }), windows: [{ ...win, used_pct: "10" }] },
      { ...provider({ id: "mode" }), mode: "autre" },
      { ...provider({ id: "source" }), source: undefined },
      { ...provider({ id: "spent" }), spent_today_usd: "0" },
      { ...provider({ id: "balance" }), balance: { amount: "1", currency: "USD" } },
    ] });
    assert.deepEqual(skewed?.providers.map((p) => p.id), ["ok"]);
    assert.equal(parseUsageQuotas({ ...quotas(), today: { spent_usd: 0.1, limit_spent_usd: 0 } }), null);
    assert.equal(parseUsageQuotas({ ...quotas(), month: { spent_usd: "4" } }), null);
  });

  it("applyQuotaUpdate : remplace l'IA connue, ajoute la nouvelle, ne mute rien", () => {
    const q = quotas();
    const updated = applyQuotaUpdate(q, provider({ id: "grok_api", name: "Grok mis à jour" }));
    assert.deepEqual(updated.providers.map((p) => p.name), ["Grok mis à jour", "boby-local"]);
    assert.equal(q.providers[0]!.name, "grok_api");
    assert.deepEqual(applyQuotaUpdate(q, provider({ id: "kimi" })).providers.map((p) => p.id), ["grok_api", "boby-local", "kimi"]);
  });
});

// --- Fini cette nuit ------------------------------------------------------------

const dayItem = (id: string, status: string, iso: string): DayItem => ({ id, title: `Tâche ${id}`, status, at: iso, target: { nav: "agentic-runs" } });
const dayOf = (items: DayItem[], total = items.length): Day => ({
  ok: true, generated_at: new Date(NOW).toISOString(),
  to_validate: { items: [], total: 0, ready: 0, to_renew: 0 }, today: { items, total }, todo: { items: [], total: 0 },
  budget: { spent_usd: 0, limit_usd: 0 },
});

describe("finishedOvernight", () => {
  it("terminés depuis 20 h la veille, heure de Paris, plus récents d'abord", () => {
    const day = dayOf([
      dayItem("before", "done", "2026-10-13T17:59:00Z"),
      dayItem("edge", "done", "2026-10-13T18:00:00Z"),
      dayItem("routine", "ok", "2026-10-14T01:12:00Z"),
      dayItem("job", "DONE", "2026-10-14T04:00:00Z"),
      dayItem("running", "running", "2026-10-14T05:00:00Z"),
      dayItem("aborted", "aborted", "2026-10-14T05:00:00Z"),
      dayItem("skipped", "skipped", "2026-10-14T05:00:00Z"),
      dayItem("future", "done", "2026-10-14T07:00:00Z"),
      dayItem("bad", "done", "pas une date"),
    ]);
    const night = finishedOvernight(day, NOW);
    assert.equal(night.since_ms, at("2026-10-13T18:00:00Z"));
    assert.deepEqual(night.items.map((i) => [i.id, i.time_label]), [
      ["job", t("6~h")], ["routine", t("3~h~12")], ["edge", t("20~h")],
    ]);
    assert.deepEqual(night.items[0], { id: "job", title: "Tâche job", at_ms: at("2026-10-14T04:00:00Z"), time_label: t("6~h"), target: { nav: "agentic-runs" } });
    assert.equal(night.partial, false);
  });

  it("partielle si /api/day a tronqué la liste ou si la fenêtre dépasse ses 24 h", () => {
    assert.equal(finishedOvernight(dayOf([], 25), NOW).partial, true);
    assert.equal(finishedOvernight(dayOf([]), at("2026-10-14T18:30:00Z")).partial, true);
    assert.deepEqual(finishedOvernight(dayOf([]), NOW).items, []);
  });

  it("autour de minuit et du changement d'heure du 25 octobre", () => {
    assert.equal(overnightStart(at("2026-10-14T21:59:00Z")), at("2026-10-13T18:00:00Z"));
    assert.equal(overnightStart(at("2026-10-14T22:00:00Z")), at("2026-10-14T18:00:00Z"));
    assert.equal(overnightStart(at("2026-10-25T07:00:00Z")), at("2026-10-24T18:00:00Z"));
    assert.equal(overnightStart(at("2026-10-26T07:00:00Z")), at("2026-10-25T19:00:00Z"));
    assert.equal(overnightStart(at("2026-11-01T07:00:00Z")), at("2026-10-31T19:00:00Z"));
    // La nuit du 24 au 25 octobre dure une heure de plus : 3 h 30 CET compte.
    const day = dayOf([dayItem("cet", "done", "2026-10-25T02:30:00Z"), dayItem("cest", "done", "2026-10-25T00:30:00Z")]);
    assert.deepEqual(finishedOvernight(day, at("2026-10-25T07:00:00Z")).items.map((i) => i.time_label), [t("3~h~30"), t("2~h~30")]);
  });
});

// --- Routines du jour --------------------------------------------------------------

describe("routinesToday", () => {
  it("prochaines exécutions du jour de Paris, triées, routines suspendues écartées", () => {
    const res = routinesToday({
      enabled: true,
      routines: [
        routine({ id: "late", name: "Bilan", nextRunAt: "2026-10-14T16:30:00Z" }),
        routine({ id: "early", name: "Revue", nextRunAt: "2026-10-14T05:00:00Z", action: { kind: "notify", text: "x" } }),
        routine({ id: "midnight", nextRunAt: "2026-10-13T22:00:00Z" }),
        routine({ id: "tomorrow", nextRunAt: "2026-10-14T22:00:00Z" }),
        routine({ id: "yesterday", nextRunAt: "2026-10-13T21:59:00Z" }),
        routine({ id: "off", enabled: false, nextRunAt: "2026-10-14T10:00:00Z" }),
        routine({ id: "none", nextRunAt: null }),
      ],
    }, NOW);
    assert.equal(res.scheduler_on, true);
    assert.deepEqual(res.items.map((r) => [r.id, r.time_label]), [["midnight", t("0~h")], ["early", t("7~h")], ["late", t("18~h~30")]]);
    assert.deepEqual(res.items[2], { id: "late", name: "Bilan", at_ms: at("2026-10-14T16:30:00Z"), time_label: t("18~h~30"), ais: ["claude", "codex"] });
    assert.deepEqual(res.items[1]!.ais, []);
  });

  it("routines désactivées globalement : rien n'est annoncé", () => {
    assert.deepEqual(routinesToday({ enabled: false, routines: [routine({ id: "a", nextRunAt: "2026-10-14T10:00:00Z" })] }, NOW), { scheduler_on: false, items: [] });
  });

  it("le 25 octobre dure 25 h : 23 h 30 CET compte, minuit suivant non", () => {
    const res = routinesToday({
      enabled: true,
      routines: [
        routine({ id: "first", nextRunAt: "2026-10-24T22:00:00Z" }),
        routine({ id: "before", nextRunAt: "2026-10-24T21:59:00Z" }),
        routine({ id: "last", nextRunAt: "2026-10-25T22:30:00Z" }),
        routine({ id: "next", nextRunAt: "2026-10-25T23:00:00Z" }),
      ],
    }, at("2026-10-25T10:00:00Z"));
    assert.deepEqual(res.items.map((r) => [r.id, r.time_label]), [["first", t("0~h")], ["last", t("23~h~30")]]);
  });
});

// --- Dépenses 7 jours -------------------------------------------------------------

const usage = (values: number[], start = "2026-10-08", extra: Record<string, unknown> = {}): Record<string, unknown> => {
  const base = Date.parse(`${start}T00:00:00Z`);
  const days = values.map((v, i) => ({ date: new Date(base + i * 86_400_000).toISOString().slice(0, 10), estimatedUsd: v }));
  return { basis: "persisted_messages_estimate_v1", timezone: "UTC", days, totalEstimatedUsd: days.reduce((a, d) => a + d.estimatedUsd, 0), ...extra };
};

describe("spendWeek", () => {
  it("réponse invalide ou en erreur : null", () => {
    assert.equal(spendWeek(null), null);
    assert.equal(spendWeek({ error: "unauthorized" }), null);
    assert.equal(spendWeek(usage([1, 2, 3])), null);
  });

  it("points normalisés, libellés français, dépense des agents en info-bulle", () => {
    const week = spendWeek(usage([0.1, 0.4, 0, 0.2, 0.8, 0.05, 0.12], "2026-10-08", { dailyBudgetUsd: 3, agentCostsUsd: [0, 0.01, 0, 0, 0.02, 0, 0.03] }))!;
    assert.equal(week.points.length, 7);
    assert.deepEqual(week.points.map((p) => p.x), [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1]);
    assert.deepEqual(week.points.map((p) => p.y), [0.125, 0.5, 0, 0.25, 1, 0.0625, 0.15]);
    assert.deepEqual(week.points[6], {
      date: "2026-10-14", day_label: "mer. 14 oct.", usd: 0.12, agent_usd: 0.03, x: 1, y: 0.15,
      tooltip: t("mer. 14 oct.~: 0,12~$ estimés pour vos conversations, 0,03~$ pour les agents"),
    });
    assert.equal(week.points[0]!.day_label, "jeu. 8 oct.");
    assert.equal(week.total_label, t("1,67~$ sur 7 jours"));
    assert.equal(week.note, "Estimation d’après vos conversations, par jour UTC.");
  });

  it("sans plafond lisible : pas de dépense agents ; semaine à zéro : courbe plate ; le 1er du mois", () => {
    const week = spendWeek(usage([0, 0, 0, 0, 0, 0, 0], "2026-10-28"))!;
    assert.deepEqual(week.points.map((p) => p.y), [0, 0, 0, 0, 0, 0, 0]);
    assert.equal(week.points[0]!.agent_usd, null);
    assert.equal(week.points[4]!.day_label, "dim. 1er nov.");
    assert.equal(week.points[4]!.tooltip, t("dim. 1er nov.~: 0,00~$ estimés pour vos conversations"));
    assert.equal(week.total_usd, 0);
  });
});

// --- Chargement -----------------------------------------------------------------------

interface Calls { [k: string]: unknown[] }
function fakeClient(over: Partial<Record<string, (...a: never[]) => Promise<unknown>>> = {}): { client: DashboardClient; calls: Calls } {
  const calls: Calls = {};
  const track = <A extends unknown[]>(name: string, fn: (...a: A) => Promise<unknown>) => (...a: A): Promise<unknown> => {
    (calls[name] ??= []).push(a.length <= 1 ? a[0] : a);
    const o = over[name] as ((...a: A) => Promise<unknown>) | undefined;
    return (o ?? fn)(...a);
  };
  const routinesList = [
    routine({ id: "r1", name: "Revue", nextRunAt: "2026-10-14T16:00:00Z", lastRunAt: ago(1) }),
    routine({ id: "r2", updatedAt: ago(5), nextRunAt: null }),
  ];
  const client: DashboardClient = {
    agenticRuns: track("agenticRuns", async (q: { status: string; limit: number }) =>
      ({ ok: true, runs: q.status === "running" ? [agentic({ id: "a1", created_at: ago(6) }), agentic({ id: "a9" })] : [agentic({ id: "a2", status: "needs_confirm", updated_at: ago(30) })] })),
    activeEngineRuns: track("activeEngineRuns", async () => ({ ok: true, runs: [mission({ id: "m1", project_id: "p1", project_name: "Cuisine", agentic_run_id: "a9" })] })),
    workflows: track("workflows", async () => ({ ok: true, workflows: [workflow({ id: "w1", current_step: 1 }), workflow({ id: "w2", status: "done" })] })),
    routines: {
      list: track("routines.list", async () => ({ ok: true, enabled: true, routines: routinesList })),
      runs: track("routines.runs", async (id: string) => ({ ok: true, runs: id === "r1" ? [routineRun({ id: "rr1" })] : [] })),
    },
    listProjects: track("listProjects", async () => ({ projects: [{ id: "p1", name: "Cuisine" }, { id: "p2", name: "Perrin" }] })),
    getProjectStatus: track("getProjectStatus", async (id: string) =>
      id === "p1" ? { ok: true, last_workflow: workflow({ id: "w1", current_step: 1 }), latest_mission: null } : { ok: false, error: "projet introuvable" }),
    usageQuotas: track("usageQuotas", async () => quotas()),
    day: track("day", async () => dayOf([dayItem("d1", "done", "2026-10-14T02:00:00Z")])),
    usageCosts: track("usageCosts", async () => usage([0, 0, 0, 0, 0, 0, 0.5])),
  };
  return { client, calls };
}

describe("loadDashboard", () => {
  it("assemble toutes les sections et relie workflows et missions à leurs projets", async () => {
    const { client, calls } = fakeClient();
    const data = await loadDashboard(client, NOW);
    assert.deepEqual(calls.agenticRuns, [{ status: "running", limit: 50 }, { status: "needs_confirm", limit: 50 }]);
    assert.deepEqual(calls.activeEngineRuns, [50]);
    assert.deepEqual(calls.workflows, [50]);
    assert.deepEqual(calls.listProjects, ["active"]);
    assert.deepEqual(calls["routines.runs"], ["r1", "r2"]);
    assert.deepEqual(calls.getProjectStatus, ["p1", "p2"]);
    assert.deepEqual(data.tasks?.missing, []);
    assert.deepEqual(data.tasks?.items.map((x) => x.id), ["agentic:a2", "agentic:a1", "workflow:w1", "routine:rr1", "mission:m1"]);
    assert.equal(data.tasks?.items.find((x) => x.id === "workflow:w1")?.project, "Cuisine");
    assert.deepEqual(data.projects?.items.map((p) => [p.id, p.progress, p.running, p.waiting]), [
      ["p1", { done: 1, total: 4 }, 2, 0],
      ["p2", null, 0, 0],
    ]);
    assert.deepEqual(data.credits?.rows.map((r) => r.id), ["grok_api", "boby-local"]);
    assert.equal(data.credits?.summary.today_label, t("Aujourd’hui~: 0,18~$"));
    assert.deepEqual(data.night?.items.map((i) => i.id), ["d1"]);
    assert.equal(data.to_validate, 0);
    assert.deepEqual(data.routines_today, { scheduler_on: true, items: [{ id: "r1", name: "Revue", at_ms: at("2026-10-14T16:00:00Z"), time_label: t("18~h"), ais: ["claude", "codex"] }] });
    assert.equal(data.spend?.points.at(-1)?.y, 1);
  });

  it("tout en échec (exception ou erreur HTTP) : chaque section vaut null, rien n'est inventé", async () => {
    const boom = async (): Promise<unknown> => { throw new Error("réseau"); };
    const httpError = async (): Promise<unknown> => ({ error: "délai dépassé", httpStatus: 504 });
    const { client } = fakeClient({
      agenticRuns: boom, activeEngineRuns: httpError, workflows: boom, "routines.list": httpError,
      listProjects: boom, usageQuotas: httpError, day: boom, usageCosts: httpError,
    });
    client.routines.list = httpError;
    assert.deepEqual(await loadDashboard(client, NOW), {
      tasks: null, projects: null, credits: null, to_validate: null, night: null, routines_today: null, spend: null,
    });
  });

  it("aucune source de tâches lisible : tâches null, projets quand même affichés sans compteurs", async () => {
    const boom = async (): Promise<unknown> => { throw new Error("réseau"); };
    const { client } = fakeClient({ agenticRuns: boom, activeEngineRuns: boom, workflows: boom });
    client.routines.list = boom;
    const data = await loadDashboard(client, NOW);
    assert.equal(data.tasks, null);
    assert.deepEqual(data.projects?.items.map((p) => [p.id, p.running, p.waiting]), [["p1", null, null], ["p2", null, null]]);
    assert.equal(projectTasksLabel(data.projects!.items[0]!), "tâches non lues");
    assert.equal(data.routines_today, null);
  });

  it("sources partielles : liste marquée incomplète, sections indépendantes", async () => {
    const { client, calls } = fakeClient({
      agenticRuns: async (q: { status: string }) => (q.status === "running" ? { ok: true, runs: [agentic({ id: "a1" })] } : { error: "x" }),
      workflows: async () => ({ ok: false, error: "x" }),
    });
    client.routines.runs = async () => { throw new Error("x"); };
    client.routines.list = async () => ({ ok: true, enabled: false, routines: [routine({ id: "r1", nextRunAt: "2026-10-14T16:00:00Z" })] });
    client.day = async () => ({ ok: false, error: "x" });
    const data = await loadDashboard(client, NOW);
    assert.deepEqual(data.tasks?.missing, ["agentic", "workflows", "routines"]);
    assert.deepEqual(data.tasks?.items.map((x) => x.id), ["agentic:a1", "mission:m1"]);
    assert.deepEqual(data.routines_today, { scheduler_on: false, items: [] });
    assert.equal(data.night, null);
    assert.ok(data.projects);
    assert.equal(calls.agenticRuns?.length, 2);
  });

  it("liste lue jusqu'à son plafond : peut-être tronquée, donc marquée incomplète", async () => {
    const full = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
    const { client } = fakeClient({
      agenticRuns: async (q: { status: string }) => ({ ok: true, runs: q.status === "running" ? full(RUNS_LIMIT, (i) => agentic({ id: `a${i}` })) : [] }),
      activeEngineRuns: async () => ({ ok: true, runs: full(RUNS_LIMIT, (i) => mission({ id: `m${i}` })) }),
      workflows: async () => ({ ok: true, workflows: full(WORKFLOWS_LIMIT, (i) => workflow({ id: `w${i}`, status: "done" })) }),
    });
    assert.deepEqual((await loadDashboard(client, NOW)).tasks?.missing, ["agentic", "missions", "workflows"]);
  });

  it("source de tâches incomplète : compteurs des projets inconnus ; seules les routines manquent : comptés (une routine n'a pas de projet)", async () => {
    const partialMissions = fakeClient({ activeEngineRuns: async () => ({ error: "x" }) });
    assert.deepEqual((await loadDashboard(partialMissions.client, NOW)).projects?.items.map((p) => p.running), [null, null]);
    const { client } = fakeClient();
    client.routines.runs = async () => { throw new Error("x"); };
    const data = await loadDashboard(client, NOW);
    assert.deepEqual(data.tasks?.missing, ["routines"]);
    assert.deepEqual(data.projects?.items.map((p) => p.running), [2, 0]);
  });

  it("lecture lente bloquée : abandonnée après le délai, sa section vaut null, les autres arrivent", async () => {
    const { client } = fakeClient({ day: () => new Promise<unknown>(() => {}) });
    client.day = () => new Promise<unknown>(() => {});
    const slow = await readSlow(client, 20);
    assert.equal(slow.day, null);
    assert.ok(slow.quotas);
  });

  it("éléments mal formés (version décalée) : la source est dite illisible, l'accueil ne casse pas", async () => {
    const { client } = fakeClient({
      workflows: async () => ({ ok: true, workflows: [workflow({ id: "w1" }), { status: "running" }] }),
      activeEngineRuns: async () => ({ ok: true, runs: [{ id: "m1" }] }),
      listProjects: async () => ({ projects: [{ id: "p1" }] }),
      getProjectStatus: async () => ({ ok: true, last_workflow: { id: "w" }, latest_mission: null }),
      day: async () => ({ ok: true, to_validate: { total: "2" }, today: { items: [], total: 0 } }),
    });
    client.listProjects = async () => ({ projects: [{ id: "p1", name: "P" }] });
    client.getProjectStatus = async () => ({ ok: true, last_workflow: { id: "w" }, latest_mission: null });
    client.day = async () => ({ ok: true, to_validate: { total: "2" }, today: { items: [], total: 0 } });
    client.routines.list = async () => ({ ok: true, enabled: true, routines: [{ id: "r" }] });
    const data = await loadDashboard(client, NOW);
    assert.deepEqual(data.tasks?.missing, ["missions", "workflows", "routines"]);
    assert.deepEqual(data.projects?.items.map((p) => p.progress), [null]);
    assert.equal(data.to_validate, null);
    assert.equal(data.night, null);
    assert.equal(data.routines_today, null);
  });

  it("cible de journée inconnue ou étape de DAG mal typée : section illisible ; fournisseur WebSocket validé", async () => {
    const { client } = fakeClient();
    client.day = async () => dayOf([{ ...dayItem("d1", "done", "2026-10-14T02:00:00Z"), target: { nav: "inconnu" } } as unknown as DayItem]);
    client.getProjectStatus = async () => ({ ok: true, last_workflow: workflow({ id: "w", dag: [{ description: 42 } as never] }), latest_mission: null });
    const data = await loadDashboard(client, NOW);
    assert.equal(data.night, null);
    assert.deepEqual(data.projects?.items.map((p) => p.progress), [null, null]);
    assert.equal(isProviderQuota(provider({ id: "x" })), true);
    assert.equal(isProviderQuota(null), false);
    assert.equal(isProviderQuota({ ...provider({ id: "x" }), windows: undefined }), false);
  });

  it("un run passé de running à needs_confirm entre les deux lectures n'apparaît qu'une fois, en attente", async () => {
    const { client } = fakeClient({
      agenticRuns: async (q: { status: string }) => ({ ok: true, runs: [agentic({ id: "a1", status: q.status })] }),
      activeEngineRuns: async () => ({ ok: true, runs: [] }),
    });
    const items = (await loadDashboard(client, NOW)).tasks?.items.filter((x) => x.kind === "agentic");
    assert.deepEqual(items?.map((x) => [x.id, x.state]), [["agentic:a1", "wait"]]);
  });

  it("plus de routines que de routines sondées : liste marquée incomplète", async () => {
    const many = Array.from({ length: ROUTINES_PROBED + 1 }, (_, i) => routine({ id: `r${i}` }));
    const { client } = fakeClient();
    client.routines.list = async () => ({ ok: true, enabled: true, routines: many });
    assert.deepEqual((await loadDashboard(client, NOW)).tasks?.missing, ["routines"]);
  });

  it("première visite : les tâches s'affichent avant les lectures lentes, sans source marquée manquante", async () => {
    const { client } = fakeClient();
    const data = assemble(await readFast(client), PENDING_SLOW, NOW);
    assert.deepEqual(data.tasks?.missing, []);
    assert.deepEqual(data.tasks?.items.map((x) => x.id), ["agentic:a2", "agentic:a1", "workflow:w1", "mission:m1"]);
    assert.equal(data.credits, null);
    assert.equal(data.projects, null);
  });

  it("au plus 12 routines sondées (les plus récemment actives) et 8 projets lus", async () => {
    const many = Array.from({ length: ROUTINES_PROBED + 3 }, (_, i) =>
      routine({ id: `r${i}`, lastRunAt: i % 2 ? ago(i) : null, updatedAt: ago(100 + i) }));
    const { client, calls } = fakeClient({
      "routines.list": async () => ({ ok: true, enabled: true, routines: many }),
      listProjects: async () => ({ projects: Array.from({ length: 11 }, (_, i) => ({ id: `p${i}`, name: `P${i}` })) }),
    });
    client.routines.list = async () => ({ ok: true, enabled: true, routines: many });
    const data = await loadDashboard(client, NOW);
    assert.equal(calls["routines.runs"]?.length, ROUTINES_PROBED);
    assert.deepEqual(calls["routines.runs"]?.slice(0, 3), ["r1", "r3", "r5"]);
    assert.equal(calls.getProjectStatus?.length, PROJECTS_LIMIT);
    assert.equal(data.projects?.total, 11);
  });

  it("lectures rapides et lentes séparées : les tâches se relisent sans relire le reste", async () => {
    const { client, calls } = fakeClient();
    const slow = await readSlow(client);
    assert.equal("agenticRuns" in calls, false);
    const fast = await readFast(client);
    assert.equal(calls.agenticRuns?.length, 2);
    assert.equal(calls.listProjects?.length, 1);
    assert.deepEqual(assemble(fast, slow, NOW), await loadDashboard(client, NOW));
  });

  it("sans horloge fournie : l'instant présent", async () => {
    const { client } = fakeClient();
    const data = await loadDashboard(client);
    assert.ok(data.tasks);
  });
});

describe("mises à jour WebSocket", () => {
  it("engine.phase : phase en direct de la mission en cours, erreur marquée, le reste inchangé", async () => {
    const { client } = fakeClient();
    const data = await loadDashboard(client, NOW);
    const live = withEnginePhase(data, { runId: "m1", phase: "review", status: "started" });
    assert.deepEqual(live.tasks?.items.find((x) => x.id === "mission:m1")?.step, { label: "relecture, étape 4 sur 5", pct: 60 });
    assert.equal(data.tasks?.items.find((x) => x.id === "mission:m1")?.step?.label, "exécution, étape 2 sur 5");
    assert.equal(withEnginePhase(data, { runId: "m1", phase: "execute", status: "error" }).tasks?.items.find((x) => x.id === "mission:m1")?.state, "error");
    assert.deepEqual(withEnginePhase(data, { runId: "m1", phase: "inconnue", status: "started" }).tasks, data.tasks);
    assert.deepEqual(withEnginePhase(data, { runId: "autre", phase: "plan", status: "started" }).tasks, data.tasks);
    const waiting = { ...data, tasks: { items: [{ ...data.tasks!.items.find((x) => x.id === "mission:m1")!, state: "wait" as const }], missing: [] } };
    assert.deepEqual(withEnginePhase(waiting, { runId: "m1", phase: "plan", status: "started" }), waiting);
    const empty = { ...data, tasks: null };
    assert.equal(withEnginePhase(empty, { runId: "m1", phase: "plan", status: "started" }), empty);
  });

  it("quota.update gardé dans les lectures lentes : la relecture rapide suivante ne le défait pas", async () => {
    const { client } = fakeClient();
    const slow = await readSlow(client);
    const next = slowWithQuotaUpdate(slow, provider({ id: "grok_api", name: "Grok", balance: { amount: 0, currency: "USD" } }));
    const data = assemble(await readFast(client), next, NOW);
    assert.equal(data.credits?.rows[0]?.value_label, "Épuisé");
    assert.equal(slowWithQuotaUpdate({ ...slow, quotas: null }, provider({ id: "x" })).quotas, null);
  });

  it("quota.update : la ligne de l'IA est recalculée, la synthèse suit", async () => {
    const { client } = fakeClient();
    const data = await loadDashboard(client, NOW);
    const next = withQuotaUpdate(data, provider({ id: "grok_api", name: "Grok", balance: { amount: 0, currency: "USD" } }), NOW);
    assert.equal(next.credits?.rows[0]?.value_label, "Épuisé");
    assert.equal(next.credits?.quotas.providers[0]?.name, "Grok");
    assert.equal(data.credits?.rows[0]?.name, "grok_api");
    const none = { ...data, credits: null };
    assert.equal(withQuotaUpdate(none, provider({ id: "x" }), NOW), none);
  });
});
