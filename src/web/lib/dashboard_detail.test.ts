import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { NBSP, type DashTask } from "./dashboard.ts";
import { agenticDetail, canStop, JOURNAL_MAX, loadTaskDetail, missionDetail, workflowDetail, type DetailClient } from "./dashboard_detail.ts";

const t = (s: string): string => s.replace(/~/g, NBSP);

describe("workflowDetail", () => {
  const raw = {
    ok: true,
    workflow: {
      status: "running", current_step: 2,
      dag: [{ description: "Lire les devis" }, { tool_id: "mail.send" }, { description: "  Comparer\nles prix " }, {}],
    },
    steps: [
      { step_index: 0, tool_id: "fs.read", status: "done", error: null, started_at: "2026-10-14T06:00:00Z", finished_at: "2026-10-14T06:01:00Z" },
      { step_index: 1, tool_id: "mail.send", status: "failed", error: "refusé", started_at: "2026-10-14T06:02:00Z", finished_at: "2026-10-14T06:03:00Z" },
      { step_index: 3, tool_id: "x", status: "pending", error: null, started_at: null, finished_at: null },
    ],
  };

  it("étapes du DAG avec leur état, l'étape courante du workflow en cours", () => {
    assert.deepEqual(workflowDetail(raw)?.steps, [
      { label: "Lire les devis", state: "done" },
      { label: "mail.send", state: "failed" },
      { label: "Comparer les prix", state: "current" },
      { label: "Étape 4", state: "todo" },
    ]);
    const done = workflowDetail({ ...raw, workflow: { ...raw.workflow, status: "cancelled" } });
    assert.equal(done?.steps[2]?.state, "todo");
  });

  it("index explicites du DAG (propositions numérotées depuis 1) : états et libellés par index, pas par position", () => {
    const one = workflowDetail({
      ok: true,
      workflow: { status: "running", current_step: 2, dag: [{ index: 1, description: "Trier" }, { index: 2, description: "Renommer" }] },
      steps: [{ step_index: 1, tool_id: "fs.move", status: "done", error: null, started_at: null, finished_at: "2026-10-14T06:01:00Z" }],
    });
    assert.deepEqual(one?.steps, [{ label: "Trier", state: "done" }, { label: "Renommer", state: "current" }]);
    assert.equal(one?.journal[0]?.text, t("Trier~: terminée"));
  });

  it("journal : étapes commencées, plus récentes d'abord, erreur dite", () => {
    assert.deepEqual(workflowDetail(raw)?.journal, [
      { id: "step-1", time_label: t("8~h~03"), text: t("mail.send~: échouée, refusé"), failed: true },
      { id: "step-0", time_label: t("8~h~01"), text: t("Lire les devis~: terminée"), failed: false },
    ]);
    const running = workflowDetail({ ...raw, steps: [{ step_index: 9, tool_id: "web.get", status: "running", error: null, started_at: null, finished_at: null }] });
    assert.deepEqual(running?.journal, [{ id: "step-9", time_label: "", text: t("web.get~: en cours"), failed: false }]);
    const row = (i: number, status: string, at: string | null) => ({ step_index: i, tool_id: `t${i}`, status, error: null, started_at: null, finished_at: at });
    const order = workflowDetail({ ...raw, steps: [row(9, "running", null), row(7, "skipped", "2026-10-14T06:01:00Z"), row(8, "done", "2026-10-14T06:01:00Z")] });
    assert.deepEqual(order?.journal.map((l) => l.id), ["step-8", "step-7", "step-9"]);
  });

  it("lignes mal formées (version décalée) : null, pas d'exception", () => {
    assert.equal(workflowDetail({ ...raw, workflow: { ...raw.workflow, status: 1 } }), null);
    assert.equal(workflowDetail({ ...raw, workflow: { ...raw.workflow, current_step: "2" } }), null);
    assert.equal(workflowDetail({ ...raw, steps: [null] }), null);
    assert.equal(workflowDetail({ ...raw, workflow: { ...raw.workflow, dag: [null] } }), null);
    assert.equal(workflowDetail({ ...raw, steps: [{ step_index: "0", status: "done" }] }), null);
    assert.equal(agenticDetail({ ok: true, events: [null] }), null);
    assert.equal(agenticDetail({ ok: true, events: [{ seq: 1 }] }), null);
  });

  it("réponse illisible : null", () => {
    assert.equal(workflowDetail(null), null);
    assert.equal(workflowDetail({ ok: false }), null);
    assert.equal(workflowDetail({ ok: true, workflow: { dag: "x" }, steps: [] }), null);
    assert.equal(workflowDetail({ ok: true, workflow: { dag: [] } }), null);
    assert.equal(workflowDetail({ ok: true }), null);
  });
});

describe("agenticDetail", () => {
  const ev = (seq: number, o: Record<string, unknown> = {}): Record<string, unknown> => ({
    seq, fn_name: "call_tool", tool_id: "web.search", ok: true, blocked_by_safety: false, error: null,
    result_preview: null, created_at: "2026-10-14T06:10:00Z", ...o,
  });

  it("journal : derniers appels, succès, échec, blocage de sécurité", () => {
    const d = agenticDetail({ ok: true, events: [
      ev(1, { result_preview: "3 résultats" }),
      ev(2, { ok: false, error: "délai" }),
      ev(3, { ok: false }),
      ev(4, { tool_id: null, fn_name: "finish", blocked_by_safety: true }),
    ] });
    assert.deepEqual(d?.steps, []);
    assert.deepEqual(d?.journal.map((l) => [l.id, l.text, l.failed]), [
      ["event-4", t("finish~: bloqué par la sécurité"), true],
      ["event-3", t("web.search~: échec"), true],
      ["event-2", t("web.search~: échec, délai"), true],
      ["event-1", t("web.search~: 3 résultats"), false],
    ]);
    assert.equal(d?.journal[0]?.time_label, t("8~h~10"));
    assert.equal(agenticDetail({ ok: true, events: [ev(1)] })?.journal[0]?.text, "web.search");
  });

  it("au plus JOURNAL_MAX lignes ; réponse illisible : null", () => {
    const many = Array.from({ length: JOURNAL_MAX + 4 }, (_, i) => ev(i));
    assert.equal(agenticDetail({ ok: true, events: many })?.journal.length, JOURNAL_MAX);
    assert.equal(agenticDetail({ ok: true }), null);
    assert.equal(agenticDetail([]), null);
  });
});

describe("missionDetail", () => {
  const run = (o: Record<string, unknown>): unknown => ({ ok: true, run: { status: "executing", phase: "execute", error: null, guard_reason: null, updated_at: "2026-10-14T06:20:00Z", ...o } });

  it("enregistrement mal formé : null, pas un état de mission fabriqué", () => {
    assert.equal(missionDetail({ ok: true, run: {} }), null);
    assert.equal(missionDetail(run({ phase: 3 })), null);
    assert.equal(missionDetail(run({ error: 42 })), null);
    assert.equal(missionDetail(run({ updated_at: 1 })), null);
  });

  it("cinq phases : faites, courante, à venir ; erreur sur la phase courante ; tout fait", () => {
    assert.deepEqual(missionDetail(run({}))?.steps, [
      { label: "Planification", state: "done" },
      { label: "Exécution", state: "current" },
      { label: "Vérification", state: "todo" },
      { label: "Relecture", state: "todo" },
      { label: "Livraison", state: "todo" },
    ]);
    assert.equal(missionDetail(run({ status: "error" }))?.steps[1]?.state, "failed");
    assert.ok(missionDetail(run({ status: "done", phase: "review" }))?.steps.every((s) => s.state === "done"));
    assert.ok(missionDetail(run({ phase: null }))?.steps.every((s) => s.state === "todo"));
  });

  it("journal : erreur et garde-fou s'ils existent", () => {
    assert.deepEqual(missionDetail(run({}))?.journal, []);
    assert.deepEqual(missionDetail(run({ error: "patch refusé", guard_reason: "trop d'appels", updated_at: null }))?.journal, [
      { id: "error", time_label: "", text: "patch refusé", failed: true },
      { id: "guard", time_label: "", text: t("Garde-fou~: trop d’appels"), failed: false },
    ]);
    assert.equal(missionDetail({ ok: true, run: null }), null);
    assert.equal(missionDetail({ error: "x" }), null);
  });
});

describe("chargement et arrêt", () => {
  const task = (kind: DashTask["kind"], id: string, nav: DashTask["open"]["nav"] = "workflows"): DashTask =>
    ({ id: `${kind}:${id}`, kind, title: id, ais: [], state: "running", since_ms: 0, cost_usd: null, open: { nav, id } });
  const calls: string[] = [];
  const client: DetailClient = {
    workflow: async (id) => { calls.push(`w:${id}`); return { ok: true, workflow: { status: "running", current_step: 0, dag: [] }, steps: [] }; },
    agenticRun: async (id) => { calls.push(`a:${id}`); throw new Error("réseau"); },
    engineRun: async (id) => { calls.push(`m:${id}`); return { ok: true, run: { status: "planning", phase: "plan" } }; },
  };

  it("une lecture par type, l'identifiant sans préfixe ; routine : rien à lire ; échec : null", async () => {
    assert.deepEqual(await loadTaskDetail(client, task("workflow", "w:1")), { steps: [], journal: [] });
    assert.equal(await loadTaskDetail(client, task("agentic", "a1")), null);
    assert.equal((await loadTaskDetail(client, task("mission", "m1")))?.steps[0]?.state, "current");
    assert.equal(await loadTaskDetail(client, task("routine", "rr1")), null);
    assert.deepEqual(calls, ["w:w:1", "a:a1", "m:m1"]);
  });

  it("Arrêter : workflows en pause seulement (l'exécuteur ne relit pas l'annulation en cours de route ; une proposition se refuse dans Propositions)", () => {
    assert.equal(canStop({ ...task("workflow", "w1"), state: "paused" }), true);
    assert.equal(canStop({ ...task("workflow", "w1"), state: "wait" }), true);
    assert.equal(canStop(task("workflow", "w1")), false);
    assert.equal(canStop(task("workflow", "w1", "proposals")), false);
    assert.equal(canStop(task("agentic", "a1", "agentic-runs")), false);
    assert.equal(canStop(task("mission", "m1", "engine-runs")), false);
  });
});
