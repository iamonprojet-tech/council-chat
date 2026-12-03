import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  agenticDecidable, agenticDecisionBody, agenticStale, findPendingTool, inTab, itemsFromDay, mergeItems, nextKey, parseAgenticRun, parseEngineRun,
  bannerCheckpoint, listReply, liveConfirmIds, verifyCheckpoint, parseQuestions, parseToValidate, parseWorkflow, pausedWorkflowItems, planApprovable, planDecisionBody, planPending, prettyArgs, reversibleFact, riskLabel, shortAge, tabCounts, validUntil,
  withDetails, workflowDecisionBody, workflowFacts, type EngineRun, type InboxItem,
} from "./a_valider.ts";
import type { DayItem } from "./my_day.ts";
import type { HumanQuestion } from "./ask_human.ts";

const NOW = new Date("2026-10-14T10:00:00.000Z");
const day = (id: string, at: string, nav: DayItem["target"]["nav"] = "chats"): DayItem => ({ id, title: `T ${id}`, status: "pending", at, target: { nav } });
const q = (id: string, options: string[]): HumanQuestion => ({
  id, conversation_id: "c", question: "?", options, status: "pending", answer: null, answered_by: null, created_at: "", answered_at: null,
});

describe("a_valider", () => {
  it("itemsFromDay : type lu dans le préfixe, résumé honnête, Telegram sans écran, type inconnu ignoré", () => {
    const items = itemsFromDay([
      day("question:q1", "2026-10-14T09:00:00Z"), day("question:q2", "2026-10-14T09:00:00Z"), day("question:q3", "2026-10-14T09:00:00Z"),
      day("question:q4", "2026-10-14T09:00:00Z"),
      day("agentic_run:r1", "2026-10-14T08:00:00Z", "agentic-runs"), day("engine_plan:e:1", "2026-10-14T08:00:00Z", "engine-runs"),
      day("approval:a1", "2026-10-14T08:00:00Z", "telegram"), day("workflow:w1", "2026-10-14T08:00:00Z", "proposals"),
      day("job:j1", "2026-10-14T08:00:00Z"), day("sanspréfixe", "2026-10-14T08:00:00Z"), day(":vide", "2026-10-14T08:00:00Z"),
    ], [q("q1", ["a", "b", "c"]), q("q2", ["seule"]), q("q3", [])]);
    assert.deepEqual(items.map((i) => [i.kind, i.ref, i.summary]), [
      ["question", "q1", "Question, 3 réponses proposées"],
      ["question", "q2", "Question, 1 réponse proposée"],
      ["question", "q3", "Question, réponse libre"],
      ["question", "q4", "Question"],
      ["agentic_run", "r1", "Run agentique, attend votre accord"],
      ["engine_plan", "e:1", "Mission, plan à valider"],
      ["approval", "a1", "Approbation, se décide sur Telegram"],
      ["workflow", "w1", "Proposition, à approuver"],
    ]);
    assert.equal(items[6].target, null);
    assert.deepEqual(items[4].target, { nav: "agentic-runs" });
  });

  it("itemsFromDay : un projet prêt s'ouvre sur sa page, pas dans sa discussion", () => {
    const [m] = itemsFromDay([day("mission:m1", "2026-10-14T08:00:00Z", "chats")], []);
    assert.deepEqual([m.kind, m.ref, m.summary], ["mission", "m1", "Projet prêt, à valider"]);
    assert.deepEqual(m.target, { nav: "chats", mission_id: "m1" }, "la discussion reste la cible de repli");
  });

  it("itemsFromDay : workflow en pause et courtier listés par le serveur, sans autre écran", () => {
    const items = itemsFromDay([
      { ...day("workflow:w2", "2026-10-14T08:00:00Z", "inbox"), status: "paused" },
      { ...day("broker:fx", "2026-10-14T07:00:00Z", "inbox"), status: "proposee" },
    ], []);
    assert.deepEqual(items.map((i) => [i.kind, i.ref, i.summary, i.target]), [
      ["workflow", "w2", "Workflow, étape à confirmer", null],
      ["broker", "fx", "Action externe", null],
    ]);
  });

  it("withDetails : la liste du serveur fait foi, une source détaillée ne complète que son élément", () => {
    const mk = (key: string, summary: string): InboxItem => ({ key, kind: "workflow", ref: key, title: key, summary, at: "2026-10-14T08:00:00Z", target: null });
    const merged = withDetails([mk("workflow:a", "serveur"), mk("broker:b", "serveur")],
      [{ ...mk("broker:b", "détail"), at: "2026-10-01T00:00:00Z" }, mk("broker:absent", "détail")]);
    assert.deepEqual(merged.map((i) => [i.key, i.summary, i.at]),
      [["workflow:a", "serveur", "2026-10-14T08:00:00Z"], ["broker:b", "détail", "2026-10-14T08:00:00Z"]]);
  });

  it("onglets, fusion par date, élément suivant après une décision", () => {
    const mk = (key: string, kind: InboxItem["kind"], at: string): InboxItem => ({ key, kind, ref: key, title: key, summary: "", at, target: null });
    const a = [mk("q", "question", "2026-10-14T09:00:00Z"), mk("w", "workflow", "2026-10-14T07:00:00Z")];
    const all = mergeItems(a, [mk("b", "broker", "2026-10-14T08:00:00Z")]);
    assert.deepEqual(all.map((i) => i.key), ["q", "b", "w"]);
    assert.deepEqual(tabCounts(all), { all: 3, actions: 2, questions: 1 });
    // « Tout » = total du serveur, demandes plus anciennes non listées comprises.
    assert.deepEqual(tabCounts(all, 7), { all: 7, actions: 2, questions: 1 });
    assert.equal(inTab(all, "all"), all);
    assert.deepEqual(inTab(all, "questions").map((i) => i.key), ["q"]);
    assert.deepEqual(inTab(all, "actions").map((i) => i.key), ["b", "w"]);
    assert.equal(nextKey(all, "q"), "b");
    assert.equal(nextKey(all, "w"), "b");
    assert.equal(nextKey(all, "absent"), "q");
    assert.equal(nextKey([all[0]], "q"), null);
  });

  it("âges, échéance, risque, arguments", () => {
    assert.equal(shortAge("2026-10-14T09:48:00Z", NOW), "12 min");
    assert.equal(shortAge("2026-10-14T09:00:00Z", NOW), "1 h");
    assert.equal(shortAge("2026-10-14T09:59:50Z", NOW), "à l'instant");
    assert.match(validUntil("2026-10-14T18:05:00Z"), /^Valable jusqu’au 14 octobre à \d\d:\d\d$/);
    assert.equal(validUntil(null), "");
    assert.equal(validUntil("n'importe quoi"), "");
    assert.equal(riskLabel("high"), "élevé");
    assert.equal(riskLabel("autre"), "autre");
    assert.equal(prettyArgs('{"a":1}'), '{\n  "a": 1\n}');
    assert.equal(prettyArgs("pas du json"), "pas du json");
  });

  it("réversible : valeur, précision, ton", () => {
    assert.deepEqual(reversibleFact("Oui, supprimable ; les notifications déjà envoyées restent"),
      { label: "Réversible", value: "Oui, supprimable", detail: "Les notifications déjà envoyées restent", tone: "rev" });
    assert.deepEqual(reversibleFact("Non : ce que les jobs font ne se défait pas"),
      { label: "Réversible", value: "Non", detail: "Ce que les jobs font ne se défait pas", tone: "irrev" });
    assert.deepEqual(reversibleFact("Peut-être"), { label: "Réversible", value: "Peut-être" });
  });

  it("run agentique : lecture validée, confirmation retrouvée, faits sans invention", () => {
    assert.equal(parseAgenticRun({ ok: false }), null);
    assert.equal(parseAgenticRun({ ok: true, run: { id: "r" } }), null);
    const run = parseAgenticRun({ ok: true, run: { id: "r", goal: "But", model: "claude", pending_tool_id: "fs.write", confirm_id: "c1", created_at: "x" } });
    assert.deepEqual(run, { id: "r", goal: "But", model: "claude", pending_tool_id: "fs.write", confirm_id: "c1", created_at: "x" });
    const pendingBody = { ok: true, pending: [null, { id: "c0", tool_id: "x", args_json: "{}" }, { id: "c1", tool_id: "fs.write", args_json: "{}", risk_level: "high", reason: "écrit", estimated_cost: "0,01 $", expires_at: "e", action_sha256: "h1" }] };
    const p = findPendingTool(pendingBody, "c1");
    assert.deepEqual(p, { id: "c1", tool_id: "fs.write", args_json: "{}", risk_level: "high", reason: "écrit", estimated_cost: "0,01 $", expires_at: "e", action_sha256: "h1" });
    assert.equal(findPendingTool(pendingBody, "absent"), null);
    assert.equal(findPendingTool({ ok: true, pending: [{ id: "c2", tool_id: "x" }] }, "c2"), null);
    assert.equal(findPendingTool(null, "c1"), null);
    const bare = findPendingTool({ pending: [{ id: "c3", tool_id: "t", args_json: "{}" }] }, "c3");
    assert.deepEqual(bare, { id: "c3", tool_id: "t", args_json: "{}", risk_level: "", reason: "", estimated_cost: null, expires_at: "", action_sha256: null });
  });
  it("run agentique : la décision porte sur la confirmation et l'empreinte affichées", () => {
    const p = findPendingTool({ ok: true, pending: [{ id: "c1", tool_id: "fs.write", args_json: "{}", action_sha256: "h1" }] }, "c1");
    assert.ok(agenticDecidable(p));
    assert.deepEqual(agenticDecisionBody(p, "approved"), { decision: "approved", confirm_id: "c1", action_sha256: "h1" });
    assert.deepEqual(agenticDecisionBody(p, "denied"), { decision: "denied", confirm_id: "c1", action_sha256: "h1" });
    // Sans empreinte (serveur ancien) ou sans confirmation en attente : rien à décider ici.
    assert.equal(agenticDecidable({ ...p, action_sha256: null }), false);
    assert.equal(agenticDecidable(null), false);
    // Seuls les conflits d'action périmée se relisent ; un autre 409 (moteur du run modifié) garde son message.
    assert.equal(agenticStale({ code: "ACTION_CHANGED" }), true);
    assert.equal(agenticStale({ code: "CONFIRM_CLOSED" }), true);
    assert.equal(agenticStale({ code: "RUN_NOT_PAUSED" }), true, "run déjà repris ailleurs (400)");
    assert.equal(agenticStale({ error: "Identité du moteur absente" }), false);
    assert.equal(agenticStale(null), false);
  });

  it("mission : lecture validée, cible et frontière, décision sur la confirmation affichée", () => {
    assert.equal(parseEngineRun({ ok: true, run: { id: "e" } }), null);
    assert.equal(parseEngineRun(null), null);
    const raw = { id: "e", goal: "G", status: "awaiting_plan_approval", project_id: "p", project_name: "Garnier", access_mode: "WRITE", confirm_id: "k", plan_preview: "1. faire", planned_by_council: true, created_at: "x" };
    const run = parseEngineRun({ ok: false, code: "PLAN_CONFIRM_REISSUED", run: raw }) as EngineRun;
    assert.equal(run.legacy_plan_upgrade_available, false);
    assert.equal(run.plan_confirm_reissue_available, false);
    assert.equal((parseEngineRun({ run: { ...raw, plan_confirm_reissue_available: true } }) as EngineRun).plan_confirm_reissue_available, true);
    assert.deepEqual(planDecisionBody(run, "approved"), { decision: "approved", confirm_id: "k" });
    assert.equal(planApprovable(run), true);
    assert.equal(planPending(run), true);
    assert.equal(planPending(parseEngineRun({ run: { ...raw, status: "executing" } }) as EngineRun), false);
    assert.equal((parseEngineRun({ run: { ...raw, status: 3 } }) as EngineRun).status, "");
    const empty = parseEngineRun({ run: { ...raw, plan_preview: "", planned_by_council: "oui", access_mode: 3 } }) as EngineRun;
    assert.equal(empty.plan_preview, null);
    assert.equal(empty.planned_by_council, null);
    assert.equal(planApprovable(empty), false);
    assert.equal(planApprovable({ ...empty, legacy_plan_upgrade_available: true }), true);
  });

  it("workflow : étapes du DAG, coût réel libellé comme tel", () => {
    assert.equal(parseWorkflow({ ok: true, workflow: { id: "w" } }), null);
    const wf = parseWorkflow({ ok: true, workflow: {
      id: "w", title: "Écrire", status: "pending_approval", goal: "Créer demo.txt", cost_usd: 0, created_at: "x", expires_at: "e", payload_sha256: "h",
      dag: [{ tool_id: "fs.write", description: "Écrire demo.txt", args: { path: "demo.txt" } }, { tool_id: "fs.read", description: "" }, "bruit"],
    } });
    assert.deepEqual(wf!.steps, [{ tool_id: "fs.write", description: "Écrire demo.txt", args: '{"path":"demo.txt"}' }, { tool_id: "fs.read", description: null, args: "{}" }]);
    assert.deepEqual(workflowFacts(wf!), [
      { label: "Ce qui va se passer", value: "Créer demo.txt", detail: "2 étapes" },
      { label: "Coût", value: "0,00 $ dépensés jusqu’ici", detail: "Aucune estimation de la suite n’est fournie" },
    ]);
    const bare = parseWorkflow({ ok: true, workflow: { id: "w", title: "T", created_at: "x", cost_usd: "NaN", dag: [{}] } });
    assert.deepEqual(bare, { id: "w", title: "T", goal: "", status: "", checkpoint: null, created_at: "x", cost_usd: 0, expires_at: null, payload_sha256: null, steps: [{ tool_id: "", description: null, args: "{}" }] });
    assert.deepEqual(workflowDecisionBody(wf!, "denied"), { decision: "denied", payload_sha256: "h", confirm_id: "" });
    assert.deepEqual(workflowFacts({ ...bare!, cost_usd: 1.5 }), [{ label: "Coût", value: "1,50 $ dépensés jusqu’ici", detail: "Aucune estimation de la suite n’est fournie" }]);
    assert.equal(workflowFacts({ ...wf!, steps: [wf!.steps[0]] })[0].detail, "1 étape");
  });

  it("réponses de /api/day et /api/questions validées : éléments mal formés écartés", () => {
    const good = { id: "question:q", title: "T", status: "pending", at: "2026-10-14T09:00:00Z", target: { nav: "chats", conversation_id: "c" } };
    const tv = parseToValidate({ ok: true, to_validate: { total: 4, ready: 3, to_renew: 1, items: [
      good, { ...good, id: 3 }, { ...good, target: null }, { ...good, target: { nav: "bogus" } }, { ...good, id: "workflow:w", status: 1, target: { nav: "proposals", conversation_id: 2 } }, "x",
    ] } });
    assert.deepEqual(tv, { total: 4, ready: 3, to_renew: 1, items: [good, { id: "workflow:w", title: "T", status: "", at: good.at, target: { nav: "proposals" } }] });
    // S.7 : l'état d'une demande est gardé s'il est connu, écarté sinon.
    const states = parseToValidate({ ok: true, to_validate: { total: 2, ready: 1, to_renew: 1, items: [
      { ...good, id: "engine_plan:p", state: "to_renew" }, { ...good, state: "bogus" }] } });
    assert.deepEqual(states?.items.map((i) => i.state), ["to_renew", undefined]);
    const inbox = itemsFromDay(states!.items, []);
    assert.deepEqual(inbox.map((i) => [i.state, i.summary]), [["to_renew", "Mission, plan à renouveler"], [undefined, "Question"]]);
    assert.equal(withDetails(inbox, [{ ...inbox[0], summary: "détail", state: undefined }])[0].state, "to_renew");
    for (const bad of [null, { ok: false, error: "e" }, { ok: true }, { ok: true, to_validate: { items: {}, total: 1, ready: 1, to_renew: 0 } },
      { ok: true, to_validate: { items: [], total: "1", ready: 1, to_renew: 0 } }, { ok: true, to_validate: { items: [], total: 1 } }]) {
      assert.equal(parseToValidate(bad), null, JSON.stringify(bad));
    }
    const qs = parseQuestions({ ok: true, questions: [
      { id: "q", conversation_id: "c", question: "?", options: ["a", 2], created_at: "t" }, { id: "q2", question: "?" }, { id: 1, question: "?", options: [] }, null,
      { id: "q3", question: "?", options: [] },
    ] });
    assert.deepEqual(qs.map((q) => [q.id, q.conversation_id, q.options, q.created_at]), [["q", "c", ["a"], "t"], ["q3", "", [], ""]]);
    assert.deepEqual(parseQuestions({ ok: false, error: "e" }), []);
    assert.deepEqual(parseQuestions({ ok: true, questions: "x" }), []);
  });

  it("workflow en pause : l'étape du DAG par son index réel, sa confirmation, sinon rien à approuver", () => {
    // Workflow issu du chat : index du DAG à partir de 1.
    const base = { id: "w", title: "T", goal: "G", status: "paused", confirm_id: "cf", current_step: 1, created_at: "x",
      dag: [{ index: 1, tool_id: "fs.write", description: "Écrire le classement" }, { index: 2, tool_id: "a", description: "Lire" }] };
    const steps = [{ step_index: 1, tool_id: "fs.write", args: { path: "o.csv" } }, { step_index: 2, tool_id: "a", args: {} }];
    const wf = parseWorkflow({ ok: true, workflow: base, steps })!;
    assert.deepEqual(wf.checkpoint, { confirm_id: "cf", position: 1, tool_id: "fs.write", description: "Écrire le classement", args: '{"path":"o.csv"}', verified: false });
    // Arguments résolus par l'exécuteur : ceux de la confirmation signée font foi.
    const signed = { id: "cf", tool_id: "fs.write", args_json: '{"text":"résolu"}', risk_level: "high", reason: "", estimated_cost: null, expires_at: "", action_sha256: "b".repeat(64) };
    const checked = verifyCheckpoint(wf.checkpoint!, signed);
    assert.deepEqual(checked, { ...wf.checkpoint!, args: '{"text":"résolu"}', verified: true, action_sha256: signed.action_sha256 });
    assert.equal(verifyCheckpoint(wf.checkpoint!, { ...signed, tool_id: "autre" }).verified, false);
    assert.equal(verifyCheckpoint(wf.checkpoint!, null).verified, false);
    assert.deepEqual(workflowFacts(wf)[0], { label: "Ce qui va se passer", value: "Exécuter l’étape 1 : Écrire le classement", detail: "Puis le workflow reprend" });
    assert.equal(workflowDecisionBody(wf, "approved"), null);
    assert.deepEqual(workflowDecisionBody({ ...wf, checkpoint: checked }, "approved"), { decision: "approved", confirm_id: "cf", strict: true, action_sha256: signed.action_sha256 });
    const second = parseWorkflow({ ok: true, workflow: { ...base, current_step: 2 }, steps })!;
    assert.equal(workflowFacts(second)[0].value, "Exécuter l’étape 2 : Lire");
    const outside = parseWorkflow({ ok: true, workflow: { ...base, current_step: 7, dag: [] }, steps: [{ step_index: 7, tool_id: "x" }] })!;
    assert.deepEqual(outside.checkpoint, { confirm_id: "cf", position: null, tool_id: "x", description: null, args: "{}", verified: false });
    assert.equal(workflowFacts(outside)[0].value, "Exécuter : x");
    assert.equal(parseWorkflow({ ok: true, workflow: base, steps: [] })!.checkpoint, null, "étape introuvable : rien à montrer");
    assert.equal(parseWorkflow({ ok: true, workflow: { ...base, confirm_id: null }, steps })!.checkpoint, null);
    assert.equal(parseWorkflow({ ok: true, workflow: { ...base, status: "running" }, steps })!.checkpoint, null);
  });


  it("workflows en pause sur une étape : source durable, sans cible", () => {
    const items = pausedWorkflowItems({ ok: true, workflows: [
      { id: "w1", status: "paused", confirm_id: "cf", title: "Classer", created_at: "2026-10-14T08:00:00Z" },
      { id: "w2", status: "paused", confirm_id: null, title: "Sans étape", created_at: "x" },
      { id: "w3", status: "pending_approval", confirm_id: "cf", title: "Proposition", created_at: "x" },
      { id: "w4", status: "paused", confirm_id: "cf", title: "", created_at: "x" }, null,
      { id: "w5", status: "paused", confirm_id: "expiree", title: "Expirée", created_at: "x" },
    ] }, new Set(["cf"]));
    assert.deepEqual(items, [
      { key: "workflow:w1", kind: "workflow", ref: "w1", title: "Classer", summary: "Workflow, étape à confirmer", at: "2026-10-14T08:00:00Z", target: null, version: "cf" },
      { key: "workflow:w4", kind: "workflow", ref: "w4", title: "Workflow", summary: "Workflow, étape à confirmer", at: "x", target: null, version: "cf" },
    ]);
    assert.deepEqual(pausedWorkflowItems({ ok: false }, new Set()), []);
    // Le statut du serveur fait foi (il applique l'expiration), pas l'horloge du navigateur.
    const live = liveConfirmIds({ ok: true, pending: [
      { id: "a", status: "pending", expires_at: "2026-10-14T09:55:00Z" }, { id: "b", status: "expired" }, { status: "pending" }, null,
    ] });
    assert.deepEqual([...live], ["a"]);
    assert.deepEqual([...liveConfirmIds(null)], []);
  });

  it("réponse de liste exploitable, vide comprise ; informe, non", () => {
    assert.equal(listReply({ ok: true, effects: [] }, "effects"), true);
    assert.equal(listReply({ ok: true }, "effects"), false);
    assert.equal(listReply({ ok: true, effects: "x" }, "effects"), false);
    assert.equal(listReply({ ok: false, effects: [] }, "effects"), false);
    assert.equal(listReply(null, "effects"), false);
  });
});

it("bannerCheckpoint exige les arguments et l’empreinte de l’action affichée", () => {
  const sha = "a".repeat(64);
  const signed = { id: "c1", tool_id: "notes.add", args_json: '{"note":"Bleu"}', risk_level: "", reason: "", estimated_cost: null, expires_at: "", action_sha256: sha };
  const ok = bannerCheckpoint("notes.add", "c1", signed, "approved");
  assert.equal(ok.args, signed.args_json);
  assert.deepEqual(ok.body, { decision: "approved", confirm_id: "c1", strict: true, action_sha256: sha });
  for (const other of [null, { ...signed, id: "autre" }, { ...signed, tool_id: "notes.list" }, { ...signed, action_sha256: null }, { ...signed, args_json: "" }]) {
    const blocked = bannerCheckpoint("notes.add", "c1", other, "approved");
    assert.equal(blocked.body, null);
    assert.equal(blocked.args, null);
    assert.deepEqual(bannerCheckpoint("notes.add", "c1", other, "denied").body, { decision: "denied", confirm_id: "c1" });
  }
});
